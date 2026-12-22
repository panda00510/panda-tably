import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { connect } from "node:net";
import { Client } from "pg";
import { AUTH_DIR, E2E_DATABASE_URL, E2E_DB, E2E_PORT } from "./env";

/** 删掉并重建 e2e 专用库，迁移 + 灌数据 + 建 e2e 员工；随机密码只放在内存（环境变量）里。 */
export default async function globalSetup() {
  const url = new URL(E2E_DATABASE_URL);
  if (url.pathname !== `/${E2E_DB}`) throw new Error(`E2E_DATABASE_URL 必须指向 ${E2E_DB}（拒绝碰其他库）`);

  await assertPortFree(E2E_PORT);

  // 用同一个账号连维护库 postgres 来建库。
  const adminUrl = new URL(E2E_DATABASE_URL);
  adminUrl.pathname = "/postgres";
  const admin = new Client({ connectionString: adminUrl.toString() });
  await admin.connect();
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${E2E_DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${E2E_DB}`);
  } finally {
    await admin.end();
  }

  mkdirSync(AUTH_DIR, { recursive: true });
  const metaFile = `${AUTH_DIR}/meta.json`;
  const password = randomBytes(18).toString("base64url");
  execFileSync("pnpm", ["exec", "tsx", "scripts/e2e-prepare.mts"], {
    stdio: "inherit",
    env: { ...process.env, DATABASE_URL: E2E_DATABASE_URL, E2E_PASSWORD: password, E2E_META_FILE: metaFile },
  });

  // 只有测试进程里的环境变量（worker 会继承），不写文件。
  process.env.E2E_PASSWORD = password;
  const meta = JSON.parse(readFileSync(metaFile, "utf8")) as { branchId: number; busyBranchId: number; raceBranchId: number; timeZone: string };
  process.env.E2E_BRANCH_ID = String(meta.branchId);
  process.env.E2E_BUSY_BRANCH_ID = String(meta.busyBranchId);
  process.env.E2E_RACE_BRANCH_ID = String(meta.raceBranchId);
  process.env.E2E_TIMEZONE = meta.timeZone;
}

/** 上一次 e2e 被强行中断时，它起的 next start 会留在端口上：说清是谁占着，让人自己决定停不停（这里绝不代杀）。 */
async function assertPortFree(port: number) {
  const busy = await new Promise<boolean>((resolve) => {
    const socket = connect({ host: "localhost", port });
    socket.once("connect", () => resolve(true));
    socket.once("error", () => resolve(false));
    socket.once("close", () => resolve(false));
    socket.once("connect", () => socket.destroy());
  });
  if (!busy) return;
  let holder = "";
  try {
    holder = execFileSync("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN"], { encoding: "utf8" });
  } catch {
    holder = `（用 netstat -ano | findstr :${port} 看是谁）`;
  }
  throw new Error(`e2e 要用的端口 ${port} 被占着：\n${holder}\n多半是上一次被中断的 e2e 留下的 next start。确认后自己停掉（kill <PID>），再重跑。`);
}
