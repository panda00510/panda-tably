import { getEnv, type Env } from "@/lib/env";
import { logAdapter, type WhatsAppAdapter } from "./adapter";
import { processDueNotifications } from "./service";
import { TEMPLATE_NAMES, type TemplateName } from "./templates";
import { createCloudApiAdapter } from "./whatsapp-cloud";

/** 通知类型 → 配置它的环境变量。Record 保证新增通知类型时必须同时在 env.ts 加变量，否则过不了类型检查。 */
export const TEMPLATE_ENV_KEYS = {
  reservation_confirmed: "WHATSAPP_TEMPLATE_RESERVATION_CONFIRMED",
  reservation_rescheduled: "WHATSAPP_TEMPLATE_RESERVATION_RESCHEDULED",
  reservation_cancelled: "WHATSAPP_TEMPLATE_RESERVATION_CANCELLED",
} as const satisfies Record<TemplateName, keyof Env>;

type AdapterEnv = Pick<Env, "WHATSAPP_ACCESS_TOKEN" | "WHATSAPP_PHONE_NUMBER_ID" | "WHATSAPP_API_VERSION" | "WHATSAPP_LANGUAGE_EN" | "WHATSAPP_LANGUAGE_ZH"> &
  Partial<Pick<Env, (typeof TEMPLATE_ENV_KEYS)[TemplateName]>>;

/**
 * 配了 WhatsApp 发送凭据用 Cloud API（发模板消息），否则用只打日志的适配器（什么也不会发出去）。
 * unsendable：没配模板名的通知类型——它们不会真正发出（只记日志）；用日志适配器时是全部类型。worker 启动时打印。
 */
export function selectAdapter(env: AdapterEnv): { adapter: WhatsAppAdapter; kind: "whatsapp-cloud" | "log"; unsendable: TemplateName[] } {
  if (!(env.WHATSAPP_ACCESS_TOKEN && env.WHATSAPP_PHONE_NUMBER_ID)) return { adapter: logAdapter, kind: "log", unsendable: [...TEMPLATE_NAMES] };
  const templates: Partial<Record<TemplateName, string>> = {};
  for (const t of TEMPLATE_NAMES) {
    const name = env[TEMPLATE_ENV_KEYS[t]];
    if (name) templates[t] = name;
  }
  return {
    adapter: createCloudApiAdapter({
      accessToken: env.WHATSAPP_ACCESS_TOKEN,
      phoneNumberId: env.WHATSAPP_PHONE_NUMBER_ID,
      apiVersion: env.WHATSAPP_API_VERSION,
      templates,
      languages: { en: env.WHATSAPP_LANGUAGE_EN, zh: env.WHATSAPP_LANGUAGE_ZH },
    }),
    kind: "whatsapp-cloud",
    unsendable: TEMPLATE_NAMES.filter((t) => !templates[t]),
  };
}

/**
 * 这类通知现在能不能真的发到客人的 WhatsApp（D29）：没配发送凭据或没配这类的模板名就只记日志。
 * 页面文案跟着它走，不承诺做不到的事。
 */
export const canSendWhatsApp = (template: TemplateName, env: AdapterEnv = getEnv()): boolean => !selectAdapter(env).unsendable.includes(template);

export type WorkerOptions = {
  adapter: WhatsAppAdapter;
  /** 中止后：正在发的那一条发完就返回，不再取新的。 */
  signal: AbortSignal;
  intervalMs?: number;
  batchSize?: number;
  /** 默认 processDueNotifications；测试里注入以限定只处理自己的行。 */
  processBatch?: typeof processDueNotifications;
  log?: Pick<Console, "info" | "error">;
  /** 每成功处理完一批（包括空批）调一次：scripts/worker.mts 用它写心跳文件，给容器健康检查看。 */
  onBatch?: () => void;
};

const MAX_ERROR_WAIT_MS = 60_000;

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done);
  });
}

/**
 * 常驻循环：取一批到期通知 → 投递 → 没满一批就等 intervalMs（满批说明可能还有积压，马上再取）。
 * 重试 / 退避 / dead 都在 processDueNotifications 里按行处理；这里只管批次之间的节奏。
 * 批处理本身抛错（数据库连不上等）：记日志，等待时间翻倍（封顶 1 分钟），恢复后自动继续，不退出进程。
 * 多个 worker 同时跑是安全的（FOR UPDATE SKIP LOCKED）。
 */
export async function runWorker(opts: WorkerOptions): Promise<void> {
  const { adapter, signal, intervalMs = 5_000, batchSize = 20, processBatch = processDueNotifications, log = console } = opts;
  let failures = 0;
  while (!signal.aborted) {
    let wait = intervalMs;
    try {
      const r = await processBatch({ adapter, limit: batchSize, signal });
      failures = 0;
      opts.onBatch?.();
      const handled = r.sent + r.retried + r.dead;
      if (handled > 0) log.info(`[worker] sent=${r.sent} retried=${r.retried} dead=${r.dead}`);
      if (handled >= batchSize) wait = 0;
    } catch (e) {
      failures++;
      wait = Math.min(intervalMs * 2 ** failures, MAX_ERROR_WAIT_MS);
      log.error(`[worker] 批处理失败（连续第 ${failures} 次），${Math.round(wait / 1000)} 秒后重试：${e instanceof Error ? e.message : String(e)}`);
    }
    if (wait > 0) await sleep(wait, signal);
  }
}
