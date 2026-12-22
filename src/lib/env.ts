import { z } from "zod";

/**
 * 服务端环境变量：唯一入口。所有变量只在后端读取（没有 NEXT_PUBLIC_ 前缀，客户端组件不得导入本文件）。
 * `getEnv()` 校验全部变量，缺失或非法时抛 EnvError，信息里列出每个变量名（不含取值，密钥不会进日志）。
 * 启动时由 src/instrumentation.ts（Next 服务）和 scripts/worker.mts（通知 worker）各调用一次，配置有误就起不来，
 * 而不是等到第一个请求或第一条通知才炸。
 * 每次调用都重新解析（十几个字段，开销可忽略），好处是测试里 vi.stubEnv 立刻生效，不需要缓存重置。
 */

/** 空串当作没设置：docker env 文件里常见 `FOO=`。 */
const blankToUndefined = (v: unknown) => (typeof v === "string" && v.trim() === "" ? undefined : v);
const optional = <T extends z.ZodType>(schema: T) => z.preprocess(blankToUndefined, schema.optional());

const secret = z.string().min(16, "至少 16 个字符（建议 openssl rand -base64 32 生成）");

// Meta 的模板名：小写字母、数字、下划线。语言代码：en、zh_CN、en_US…
const templateName = z.string().regex(/^[a-z0-9_]{1,512}$/, "只能是小写字母、数字和下划线（Meta 后台里的模板名）");
const languageCode = z.string().regex(/^[a-z]{2,3}(_[A-Za-z]{2,4})?$/, "形如 en、zh_CN");

/** http + 私网 IPv4（10/8、172.16/12、192.168/16、169.254/16）。 */
const LAN_HTTP = /^http:\/\/(10(\.\d{1,3}){3}|172\.(1[6-9]|2\d|3[01])(\.\d{1,3}){2}|(192\.168|169\.254)(\.\d{1,3}){2})(:\d+)?$/;

const schema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    DATABASE_URL: z.string().regex(/^postgres(ql)?:\/\/.+/, "必须是 postgres:// 或 postgresql:// 开头的连接串"),
    // 每个进程（网站、通知 worker 各算一个）最多开几个数据库连接。
    DATABASE_POOL_MAX: z.preprocess(blankToUndefined, z.coerce.number().int().min(2).max(200).default(10)),
    // 站点对外地址（二维码、WhatsApp 链接用）。生产必填，见下面的 superRefine。
    APP_URL: optional(z.url({ protocol: /^https?$/ }).transform((v) => v.replace(/\/+$/, ""))),
    // 只给 `pnpm local --lan` 用（脚本自动设置）：允许生产构建的 APP_URL 是局域网 IP 的 http 地址，让同一 Wi-Fi 的手机扫码点单。
    // 不放松登录 cookie：仍带 Secure，别的设备经 http 登不上员工账号。绝不要写进正式部署的 .env。
    ALLOW_LAN_HTTP: optional(z.literal("1")),
    // WhatsApp：入站回调。WEBHOOK_SECRET = 自建简易回调的共享密钥；APP_SECRET = Meta 应用密钥（X-Hub-Signature-256 验签）；
    // VERIFY_TOKEN = Meta 配置回调地址时的 GET 握手口令。
    WHATSAPP_WEBHOOK_SECRET: optional(secret),
    WHATSAPP_APP_SECRET: optional(secret),
    WHATSAPP_VERIFY_TOKEN: optional(secret),
    // WhatsApp：外发（Cloud API）。两项都设置才启用真实投递，否则 worker 只打日志。
    WHATSAPP_ACCESS_TOKEN: optional(z.string().min(1)),
    WHATSAPP_PHONE_NUMBER_ID: optional(z.string().regex(/^\d+$/, "必须是纯数字（Meta 后台的 Phone number ID）")),
    WHATSAPP_API_VERSION: z.preprocess(blankToUndefined, z.string().regex(/^v\d+\.\d+$/, "形如 v27.0").default("v27.0")),
    // WhatsApp 模板消息（Meta 后台审核通过的模板名）。哪类通知没配，那类通知就只记日志、不发（绝不退回发纯文本）。
    WHATSAPP_TEMPLATE_RESERVATION_CONFIRMED: optional(templateName),
    WHATSAPP_TEMPLATE_RESERVATION_RESCHEDULED: optional(templateName),
    WHATSAPP_TEMPLATE_RESERVATION_CANCELLED: optional(templateName),
    // 预订语种 → Meta 语言代码（模板要用这个语言提交并审核通过）。
    WHATSAPP_LANGUAGE_EN: z.preprocess(blankToUndefined, languageCode.default("en")),
    WHATSAPP_LANGUAGE_ZH: z.preprocess(blankToUndefined, languageCode.default("zh_CN")),
    // worker 调度。
    WORKER_POLL_INTERVAL_MS: z.preprocess(blankToUndefined, z.coerce.number().int().min(500).max(300_000).default(5_000)),
    WORKER_BATCH_SIZE: z.preprocess(blankToUndefined, z.coerce.number().int().min(1).max(100).default(20)),
    // 备份（scripts/backup.mts、restore-check.mts）：pg_dump / pg_restore 所在目录（不在 PATH 里时，如 Windows 的 PostgreSQL\18\bin）、备份目录、保留份数。
    PG_BIN_DIR: optional(z.string().min(1)),
    BACKUP_DIR: optional(z.string().min(1)),
    BACKUP_KEEP: z.preprocess(blankToUndefined, z.coerce.number().int().min(1).max(3650).default(14)),
  })
  .superRefine((env, ctx) => {
    const issue = (path: string, message: string) => ctx.addIssue({ code: "custom", path: [path], message });
    if (!env.WHATSAPP_ACCESS_TOKEN !== !env.WHATSAPP_PHONE_NUMBER_ID) {
      issue(env.WHATSAPP_ACCESS_TOKEN ? "WHATSAPP_PHONE_NUMBER_ID" : "WHATSAPP_ACCESS_TOKEN", "WHATSAPP_ACCESS_TOKEN 与 WHATSAPP_PHONE_NUMBER_ID 必须同时设置");
    }
    // 订座确认 / 改期模板的最后一个变量是订座链接：没有 APP_URL 就拼不出来。
    if ((env.WHATSAPP_TEMPLATE_RESERVATION_CONFIRMED || env.WHATSAPP_TEMPLATE_RESERVATION_RESCHEDULED) && !env.APP_URL) {
      issue("APP_URL", "配置了订座确认 / 改期的 WhatsApp 模板时必须设置 APP_URL（模板里有订座链接）");
    }
    // next build 阶段（Docker 构建时没有运行时变量）不检查生产必填项。
    if (env.NODE_ENV !== "production" || process.env.NEXT_PHASE === "phase-production-build") return;
    if (!env.APP_URL) {
      issue("APP_URL", "生产环境必须设置（含 https://，不带结尾斜杠），否则二维码和 WhatsApp 里的链接会取当时请求的域名");
    } else if (!env.APP_URL.startsWith("https://") && !/^http:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(env.APP_URL) && !(env.ALLOW_LAN_HTTP && LAN_HTTP.test(env.APP_URL))) {
      issue("APP_URL", "生产环境必须是 https:// 地址（员工登录 cookie 带 Secure 属性，http 下登不上）；本机试跑可用 http://localhost");
    }
  });

export type Env = z.infer<typeof schema>;

export class EnvError extends Error {
  constructor(readonly problems: { name: string; message: string }[]) {
    super(
      `环境变量配置有误（${problems.length} 项）：\n${problems.map((p) => `  - ${p.name}：${p.message}`).join("\n")}\n` +
        "请对照 .env.example 修正后重启。",
    );
    this.name = "EnvError";
  }
}

export function getEnv(source: Record<string, string | undefined> = process.env): Env {
  const parsed = schema.safeParse(source);
  if (parsed.success) return parsed.data;
  const seen = new Set<string>();
  const problems = parsed.error.issues.map((i) => {
    const name = String(i.path[0] ?? "(env)");
    const raw = source[name];
    // 只给「未设置」或校验提示，绝不回显取值。
    return { name, message: i.code === "invalid_type" && (raw === undefined || raw.trim() === "") ? "未设置" : i.message };
  });
  // 同一个变量可能触发多条校验（如 URL 格式 + 生产必须 https）：每个变量名只报第一条。
  throw new EnvError(problems.filter((p) => !seen.has(p.name) && seen.add(p.name)));
}
