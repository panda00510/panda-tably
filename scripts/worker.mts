// 通知 worker：常驻进程，不断把 notification_outbox 里到期的通知投递出去；每小时顺带清掉过了营业日的候位个人数据和过期的登录会话、补标滞留在「已入座」的预订。启动：pnpm worker
// 配了 WHATSAPP_ACCESS_TOKEN + WHATSAPP_PHONE_NUMBER_ID 且配了该类通知的模板名才真发（模板消息，不发纯文本），否则只打日志。收到 SIGTERM / SIGINT 后发完正在发的那一条就退出。
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
const { purgeExpiredSessions } = await import("@/modules/auth");
const { runWorker, selectAdapter } = await import("@/modules/notifications");
const { completeEndedSeatedReservations, purgeWaitlists } = await import("@/modules/reservation");
const { adapter, kind, unsendable } = selectAdapter(env);
const stop = new AbortController();
for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.once(sig, () => {
    // pnpm local 下 Ctrl-C 和父进程各发一次信号，提示只打一遍。
    if (!stop.signal.aborted) console.info(`[worker] 收到 ${sig}，发完正在发的那一条后退出`);
    stop.abort();
  });
}

console.info(`[worker] 启动：适配器=${kind}，间隔 ${env.WORKER_POLL_INTERVAL_MS}ms，每批 ${env.WORKER_BATCH_SIZE} 条`);
if (kind === "log") console.info("[worker] 没有配置 WhatsApp 发送凭据：通知只会记录日志，不会真正发出");
else if (unsendable.length > 0) console.info(`[worker] 以下通知类型没配 WhatsApp 模板名，只记日志、不会发出：${unsendable.join("、")}（见 .env.example 的 WHATSAPP_TEMPLATE_*）`);
else console.info("[worker] 所有通知类型都已配置 WhatsApp 模板");
// D33：候位名单的姓名、手机号只留到营业日结束。每小时查一次（各店打烊时间不同），过期的登录会话一起删。
// 顺带把关台时没标上「已完成」、停在已入座的预订补上。出错下一轮再试；各项自己兜住，一项失败不影响别的。
const attempt = (what: string, run: () => Promise<unknown>) =>
  run().catch((e) => console.error(`[worker] 清理${what}失败：${e instanceof Error ? e.message : String(e)}`));
const purge = () => Promise.all([attempt("过期候位", purgeWaitlists), attempt("过期会话", purgeExpiredSessions), attempt("滞留的已入座预订", () => completeEndedSeatedReservations())]);
let purging = purge();
const purgeTimer = setInterval(() => (purging = purge()), 3_600_000);

// 心跳：compose.prod.yaml 的健康检查看这个文件多久没更新（数据库一直连不上时就不再更新）。写不进去不影响发通知。
const heartbeat = join(tmpdir(), "worker-heartbeat");
const beat = () => {
  try {
    writeFileSync(heartbeat, String(Date.now()));
  } catch {}
};

try {
  await runWorker({ adapter, signal: stop.signal, intervalMs: env.WORKER_POLL_INTERVAL_MS, batchSize: env.WORKER_BATCH_SIZE, onBatch: beat });
} finally {
  clearInterval(purgeTimer);
  await purging;
  await pool.end();
}
console.info("[worker] 已退出");
