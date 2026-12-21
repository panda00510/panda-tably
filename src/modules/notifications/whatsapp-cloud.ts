import type { Locale } from "@/i18n/routing";
import { logAdapter, PermanentDeliveryError, type OutboundMessage, type WhatsAppAdapter } from "./adapter";
import type { TemplateName } from "./templates";

export type CloudApiConfig = {
  accessToken: string;
  phoneNumberId: string;
  apiVersion: string;
  /** 通知类型 → Meta 后台已审核通过的模板名。没配的类型不会发出（只记日志），绝不退回发纯文本。 */
  templates: Partial<Record<TemplateName, string>>;
  /** 预订语种 → Meta 的语言代码（如 en、zh_CN）。 */
  languages: Record<Locale, string>;
};

const REQUEST_TIMEOUT_MS = 10_000;

type ErrorClass = { kind: "template" | "window" | "recipient" | "rate_limit" | "auth" | "server" | "rejected"; permanent: boolean };

// Graph API 错误码 → 分类。码表来自 Meta 的 Cloud API 错误码文档；没列出的码按 HTTP 状态兜底（见 classify）。
const CODE_CLASS: Record<number, ErrorClass> = {
  // 模板：不存在 / 未批准 / 语言不对（132001）、变量个数或格式不对、被暂停 / 禁用 / 违规。都要人改了配置或模板才会好，重试没用。
  132001: { kind: "template", permanent: true },
  132000: { kind: "template", permanent: true },
  132005: { kind: "template", permanent: true },
  132007: { kind: "template", permanent: true },
  132012: { kind: "template", permanent: true },
  132015: { kind: "template", permanent: true },
  132016: { kind: "template", permanent: true },
  // 24 小时窗口外只能发模板（模板消息本不该碰到；碰到说明请求不是模板消息）。
  131047: { kind: "window", permanent: true },
  131051: { kind: "window", permanent: true },
  // 收件人：号码无效 / 没有 WhatsApp / 没接受条款 / 就是发送号本身 / 测试号白名单外。
  131026: { kind: "recipient", permanent: true },
  131021: { kind: "recipient", permanent: true },
  131030: { kind: "recipient", permanent: true },
  131009: { kind: "recipient", permanent: true },
  // 限流：稍后再试会好。
  130429: { kind: "rate_limit", permanent: false },
  131056: { kind: "rate_limit", permanent: false },
  131048: { kind: "rate_limit", permanent: false },
  80007: { kind: "rate_limit", permanent: false },
  80008: { kind: "rate_limit", permanent: false },
  4: { kind: "rate_limit", permanent: false },
  17: { kind: "rate_limit", permanent: false },
  613: { kind: "rate_limit", permanent: false },
  // 鉴权 / 权限：令牌过期或被吊销、权限不足。换新令牌后重试会好，所以可重试（5 次用尽仍失败才 dead）。
  190: { kind: "auth", permanent: false },
  0: { kind: "auth", permanent: false },
  10: { kind: "auth", permanent: false },
  131005: { kind: "auth", permanent: false },
  // 服务端暂时故障。
  131000: { kind: "server", permanent: false },
  131016: { kind: "server", permanent: false },
  131057: { kind: "server", permanent: false },
  2: { kind: "server", permanent: false },
};

function classify(status: number, code: number | undefined): ErrorClass {
  const byCode = code === undefined ? undefined : CODE_CLASS[code];
  if (byCode) return byCode;
  if (status === 401 || status === 403) return { kind: "auth", permanent: false };
  if (status === 429) return { kind: "rate_limit", permanent: false };
  if (status === 408 || status >= 500) return { kind: "server", permanent: false };
  // 其余 4xx（参数不合法等）重试也没用。
  return { kind: "rejected", permanent: true };
}

const LABEL: Record<ErrorClass["kind"], string> = {
  template: "template missing / not approved / parameters mismatch",
  window: "outside 24h window (free text not allowed)",
  recipient: "recipient not reachable",
  rate_limit: "rate limited",
  auth: "authentication / permission",
  server: "WhatsApp server error",
  rejected: "request rejected",
};

/** 写进 last_error 之前清洗 Meta 返回的文字：去掉令牌、收件人号码（和任何 7 位以上的数字串），再截断。 */
function scrub(text: string, cfg: CloudApiConfig, to: string): string {
  // 令牌太短（只会出现在测试里）时按子串替换会把无关文字也打碎，交给下面的模式处理。
  const cleaned = cfg.accessToken.length >= 8 ? text.split(cfg.accessToken).join("***") : text;
  return cleaned
    .split(to.replace(/^\+/, ""))
    .join("***")
    .replace(/EAA[A-Za-z0-9]{10,}/g, "***")
    .replace(/\+?\d{7,}/g, "***")
    .replace(/\s+/g, " ")
    .slice(0, 200);
}

/**
 * WhatsApp Cloud API 适配器（Meta 官方，发**模板消息**）。只在配置了 WHATSAPP_ACCESS_TOKEN + WHATSAPP_PHONE_NUMBER_ID 时启用。
 * 为什么只发模板：商家主动发给「24 小时内没给商家发过消息」的客人，Meta 只允许发事先审核通过的模板消息，
 * 纯文本会被拒（131047），整批通知都会 dead。所以这里**永远不发 type=text**：
 * 某类通知没配模板名 → 按日志适配器处理（只记日志、标记已处理），不发出任何东西。
 * Cloud API 没有幂等键：worker 崩在「已发出、未提交」之间时，同一条消息可能重发一次（至少一次投递）。
 * 本适配器没有对真实服务调用过，只用注入的 fetch 测过请求格式和错误分类。
 */
export function createCloudApiAdapter(cfg: CloudApiConfig, fetchImpl: typeof fetch = fetch): WhatsAppAdapter {
  const url = `https://graph.facebook.com/${cfg.apiVersion}/${cfg.phoneNumberId}/messages`;
  return {
    async send(m: OutboundMessage) {
      const name = cfg.templates[m.template as TemplateName];
      if (!name) return logAdapter.send(m);
      // "" = 缺值（见 templateBodyParams）。Meta 不接受空变量，发出去只会 132000，直接判永久失败。
      if (m.bodyParams.includes("")) throw new PermanentDeliveryError(`WhatsApp template ${name}: a body parameter is missing (APP_URL was not set when this notification was queued)`);
      const language = cfg.languages[m.locale as Locale] ?? cfg.languages.en;
      let res: Response;
      try {
        res = await fetchImpl(url, {
          method: "POST",
          headers: { authorization: `Bearer ${cfg.accessToken}`, "content-type": "application/json" },
          body: JSON.stringify({
            messaging_product: "whatsapp",
            recipient_type: "individual",
            to: m.to.replace(/^\+/, ""),
            type: "template",
            template: {
              name,
              language: { code: language },
              // 没有变量的模板不能带空的 body 组件（Meta 会回 132000）。
              ...(m.bodyParams.length > 0 && { components: [{ type: "body", parameters: m.bodyParams.map((text) => ({ type: "text", text })) }] }),
            },
          }),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
      } catch (e) {
        // 网络错误 / 超时：可重试。只留错误类型，不带 fetch 抛出的原文（可能含请求细节）。
        throw new Error(`WhatsApp network error: ${e instanceof Error ? e.name : "unknown"}`);
      }
      const json = (await res.json().catch(() => null)) as { messages?: { id?: string }[]; error?: { message?: string; code?: number; error_data?: { details?: string } } } | null;
      if (res.ok) {
        const id = json?.messages?.[0]?.id;
        if (!id) throw new Error("WhatsApp response has no message id");
        return { providerMessageId: id };
      }
      const code = typeof json?.error?.code === "number" ? json.error.code : undefined;
      const cls = classify(res.status, code);
      const detail = json?.error?.error_data?.details ?? json?.error?.message;
      const reason = `WhatsApp ${LABEL[cls.kind]} (HTTP ${res.status}${code === undefined ? "" : `, code ${code}`}, template ${name}/${language})${detail ? `: ${scrub(detail, cfg, m.to)}` : ""}`;
      throw cls.permanent ? new PermanentDeliveryError(reason) : new Error(reason);
    },
  };
}
