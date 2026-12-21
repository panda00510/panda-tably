import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { Client } from "pg";
import { AUTH_DIR, E2E_DATABASE_URL, E2E_DB } from "./env";

/** 删掉并重建 e2e 专用库，迁移 + 灌数据 + 建 e2e 员工；随机密码只放在内存（环境变量）里。 */
export default async function globalSetup() {
  const url = new URL(E2E_DATABASE_URL);
  if (url.pathname !== `/${E2E_DB}`) throw new Error(`E2E_DATABASE_URL 必须指向 ${E2E_DB}（拒绝碰其他库）`);

  // 门店在新加坡：本地 23:15 之后当天剩的时间格不够订座再入座（见 scripts/e2e-prepare.mts），提前说清楚比跑到一半失败好。
  const sgNow = new Date(Date.now() + 8 * 3_600_000);
  if (sgNow.getUTCHours() * 60 + sgNow.getUTCMinutes() >= 23 * 60 + 15) {
    throw new Error("新加坡时间 23:15 之后当天没有足够的订座时间格，请过了零点再跑 pnpm e2e。");
  }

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
  process.env.E2E_BRANCH_ID = String((JSON.parse(readFileSync(metaFile, "utf8")) as { branchId: number }).branchId);
}
