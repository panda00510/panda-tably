// 通知 worker：常驻进程，不断把 notification_outbox 里到期的通知投递出去。启动：pnpm worker
// 配了 WHATSAPP_ACCESS_TOKEN + WHATSAPP_PHONE_NUMBER_ID 且配了该类通知的模板名才真发（模板消息，不发纯文本），否则只打日志。收到 SIGTERM / SIGINT 后处理完当前一批再退出。
import { EnvError, getEnv } from "@/lib/env";

let env;
try {
  env = getEnv();
} catch (e) {
  console.error(e instanceof EnvError ? e.message : e);
  process.exit(1);
}

// 先校验环境变量再加载数据库模块（静态 import 会在校验之前就创建连接池，报错就成了一大段堆栈）。
const { pool } = await import("@/lib/db");
const { runWorker, selectAdapter } = await import("@/modules/notifications");
const { adapter, kind, unsendable } = selectAdapter(env);
const stop = new AbortController();
for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.once(sig, () => {
    console.info(`[worker] 收到 ${sig}，处理完当前一批后退出`);
    stop.abort();
  });
}

console.info(`[worker] 启动：适配器=${kind}，间隔 ${env.WORKER_POLL_INTERVAL_MS}ms，每批 ${env.WORKER_BATCH_SIZE} 条`);
if (kind === "log") console.info("[worker] 没有配置 WhatsApp 发送凭据：通知只会记录日志，不会真正发出");
else if (unsendable.length > 0) console.info(`[worker] 以下通知类型没配 WhatsApp 模板名，只记日志、不会发出：${unsendable.join("、")}（见 .env.example 的 WHATSAPP_TEMPLATE_*）`);
else console.info("[worker] 所有通知类型都已配置 WhatsApp 模板");
try {
  await runWorker({ adapter, signal: stop.signal, intervalMs: env.WORKER_POLL_INTERVAL_MS, batchSize: env.WORKER_BATCH_SIZE });
} finally {
  await pool.end();
}
console.info("[worker] 已退出");
