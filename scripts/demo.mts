// 演示现场「周五晚高峰」。
//   pnpm demo         删掉并重建 panda_tably_demo，迁移、灌数据（scripts/demo-data.mts），打印一次随机生成的员工密码
//   pnpm demo:start   用这个库起开发服务器（默认端口 3000，可用 PORT=… 改）。Next 同一个目录只允许一个开发服务器，
//                     已经在跑 pnpm dev 时要先停掉它
// 只会动名为 panda_tably_demo 的库：连接串默认取 .env 的 DATABASE_URL 换掉库名；
// 也可以用 DEMO_DATABASE_URL 指定别的服务器，但库名必须还是它，否则拒绝运行。
import { spawn } from "node:child_process";
import { Client } from "pg";

const DEMO_DB = "panda_tably_demo";
const { DEMO_DATABASE_URL, DATABASE_URL, NODE_ENV, PORT = "3000" } = process.env;

function demoUrl(): string {
  const base = DEMO_DATABASE_URL || DATABASE_URL;
  if (!base) throw new Error("没有 DATABASE_URL（见 .env.example）");
  const url = new URL(base);
  if (!DEMO_DATABASE_URL) url.pathname = `/${DEMO_DB}`;
  if (url.pathname !== `/${DEMO_DB}`) throw new Error(`演示数据只能写进 ${DEMO_DB}，DEMO_DATABASE_URL 指向了别的库，已拒绝`);
  return url.toString();
}

async function recreate(url: string) {
  const admin = new URL(url);
  admin.pathname = "/postgres";
  const client = new Client({ connectionString: admin.toString() });
  await client.connect();
  try {
    await client.query(`DROP DATABASE IF EXISTS ${DEMO_DB} WITH (FORCE)`);
    await client.query(`CREATE DATABASE ${DEMO_DB}`);
  } finally {
    await client.end();
  }
}

if (NODE_ENV === "production") throw new Error("生产环境不造演示数据");
const url = demoUrl();
// 必须在导入任何业务模块之前改好：连接池在模块加载时读这个变量。
process.env.DATABASE_URL = url;

if (process.argv[2] === "start") {
  const app = spawn("pnpm", ["exec", "next", "dev", "-p", PORT], {
    stdio: "inherit",
    shell: process.platform === "win32",
    env: { ...process.env, APP_URL: `http://localhost:${PORT}` },
  });
  app.on("exit", (code) => process.exit(code ?? 0));
} else {
  await recreate(url);
  const { seedDemo } = await import("./demo-data.mjs");
  const { pool } = await import("@/lib/db");
  try {
    const { branchName, tableCount, accounts, password } = await seedDemo();
    console.log(`
演示数据已写入 ${DEMO_DB}（${branchName}：${tableCount} 张桌）。
员工账号（密码只显示这一次，${accounts.length} 个账号相同）：
${accounts.map((a) => `  ${a.email.padEnd(30)} ${a.name}`).join("\n")}
  密码：${password}
启动：pnpm local --demo（生产构建，http://localhost:3310）
  或：pnpm demo:start（开发服务器，默认 http://localhost:3000，要先停掉正在跑的 pnpm dev；PORT=3400 换端口）
`);
  } finally {
    await pool.end();
  }
}
