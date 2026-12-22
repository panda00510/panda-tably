// pnpm local：在本机跑「接近生产」的一套。生产构建 → 放进项目里的 .local/（不进版本库）→ 迁移数据库 → 起网站和通知 worker。
//   --demo        用演示库 panda_tably_demo（先 pnpm demo 造数据），不碰自己的数据，也绝不真发 WhatsApp
//   --lan         监听局域网，二维码指向本机的局域网地址，同一 Wi-Fi 的手机能扫码点单（员工仍只能在本机登录）
//   --skip-build  直接启动上一次的构建
//   --port N      端口，默认 3310（也可以在 .env 写 LOCAL_PORT）
// Ctrl-C 同时停掉两个进程。不装任何开机启动项或系统服务。
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { networkInterfaces } from "node:os";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client } from "pg";

const DIR = ".local";
const DIST = `${DIR}/next`; // Next 的构建目录（保留 cache，下次构建更快）
const APP = `${DIR}/app`; // standalone：网站跑在这里
const WORKER = `${DIR}/worker`; // worker 的源码快照：和网站是同一时刻的代码
const RUN = `${DIR}/run`;
const DEMO_DB = "panda_tably_demo";

class Stop extends Error {}
const say = (line: string) => console.log(`[local] ${line}`);

function options() {
  try {
    const { values } = parseArgs({
      options: { demo: { type: "boolean" }, lan: { type: "boolean" }, "skip-build": { type: "boolean" }, port: { type: "string" } },
    });
    const port = Number(values.port ?? process.env.LOCAL_PORT ?? 3310);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`端口不对：${values.port ?? process.env.LOCAL_PORT}`);
    return { demo: !!values.demo, lan: !!values.lan, skipBuild: !!values["skip-build"], port };
  } catch (e) {
    throw new Stop(`${(e as Error).message}\n用法：pnpm local [--demo] [--lan] [--skip-build] [--port 3311]`);
  }
}

function databaseUrl(demo: boolean): string {
  const { DATABASE_URL, DEMO_DATABASE_URL } = process.env;
  const base = (demo && DEMO_DATABASE_URL) || DATABASE_URL;
  if (!base) throw new Stop("没有 DATABASE_URL：把 .env.example 复制成 .env。");
  if (!demo) return base;
  const url = new URL(base);
  if (!DEMO_DATABASE_URL) url.pathname = `/${DEMO_DB}`;
  if (url.pathname !== `/${DEMO_DB}`) throw new Stop(`--demo 只连 ${DEMO_DB}，DEMO_DATABASE_URL 指向了别的库，已拒绝。`);
  return url.toString();
}

async function checkDatabase(url: string, demo: boolean): Promise<Client> {
  const client = new Client({ connectionString: url, connectionTimeoutMillis: 4_000 });
  try {
    await client.connect();
    return client;
  } catch (e) {
    const { host, pathname } = new URL(url); // 只打印地址和库名，绝不打印带密码的连接串
    const code = (e as { code?: string }).code;
    if (code === "3D000") throw new Stop(demo ? "还没有演示库：先运行 pnpm demo。" : `数据库 ${pathname.slice(1)} 不存在（${host}）。`);
    throw new Stop(`连不上数据库 ${host}。Docker Desktop 开着吗？打开后运行 pnpm db:up，再试一次。（${code ?? (e as Error).message}）`);
  }
}

const listening = (host: string, port: number) =>
  new Promise<boolean>((resolve) => {
    const socket = connect({ host, port });
    const done = (busy: boolean) => {
      socket.destroy();
      resolve(busy);
    };
    socket.setTimeout(1_000, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });

/** 用「能不能连上」判断端口：macOS 上别人占着 *:端口 时，单独绑 127.0.0.1 照样能成功。 */
async function checkPort(port: number, lanIp: string | null) {
  const hosts = ["127.0.0.1", "::1", ...(lanIp ? [lanIp] : [])];
  if ((await Promise.all(hosts.map((h) => listening(h, port)))).some(Boolean)) {
    const who = process.platform === "win32" ? `netstat -ano | findstr :${port}` : `lsof -nP -iTCP:${port} -sTCP:LISTEN`;
    throw new Stop(`端口 ${port} 已被占用（看是谁：${who}）。换一个端口：pnpm local --port ${port + 1}`);
  }
}

function lanAddress(): string {
  const found = Object.entries(networkInterfaces())
    .flatMap(([name, list]) => (list ?? []).map((a) => ({ name, ...a })))
    .filter((a) => a.family === "IPv4" && !a.internal && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.)/.test(a.address))
    // 有线 / Wi-Fi 排在虚拟网卡（VPN、虚拟机）和 169.254 前面
    .sort((a, b) => rank(a) - rank(b));
  if (!found[0]) throw new Stop("没找到局域网地址：这台电脑连着 Wi-Fi / 网线吗？");
  return found[0].address;
}
const rank = (a: { name: string; address: string }) => (/^(en|eth|wlan|wi-?fi|以太网)/i.test(a.name) ? 0 : 1) + (a.address.startsWith("169.254.") ? 2 : 0);

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** 另一个 pnpm local 还在跑时不能重建：它正从 .local/app 里读文件。 */
function otherInstances(): string[] {
  if (!existsSync(RUN)) return [];
  return readdirSync(RUN).filter((file) => {
    if (alive(Number(readFileSync(join(RUN, file), "utf8")))) return true;
    rmSync(join(RUN, file));
    return false;
  });
}

function build(env: NodeJS.ProcessEnv) {
  say("生产构建中（约一两分钟）…");
  // next build 会把自定义构建目录写进这两个文件：构建完还原，免得开发和类型检查跟着变。
  const restore = ["tsconfig.json", "next-env.d.ts"].filter(existsSync).map((f) => [f, readFileSync(f)] as const);
  rmSync(`${DIST}/standalone`, { recursive: true, force: true });
  try {
    execFileSync(process.execPath, ["node_modules/next/dist/bin/next", "build"], { stdio: "inherit", env: { ...env, NEXT_DIST_DIR: DIST } });
  } catch {
    throw new Stop("构建失败（见上面的报错）。上一次成功的构建还在，可以用 pnpm local --skip-build 启动。");
  } finally {
    for (const [file, content] of restore) writeFileSync(file, content);
  }

  // 整个目录改名过去（不复制）：pnpm 在 standalone 里用的相对软链保持有效。
  rmSync(APP, { recursive: true, force: true });
  renameSync(`${DIST}/standalone`, APP);
  cpSync(`${DIST}/static`, `${APP}/${DIST}/static`, { recursive: true });
  cpSync("public", `${APP}/public`, { recursive: true });
  // next build 会把 .env 抄进 standalone：删掉。密钥只通过进程环境变量传。
  for (const entry of readdirSync(APP, { recursive: true, encoding: "utf8" })) {
    if (basename(entry).startsWith(".env") && !entry.includes("node_modules")) rmSync(join(APP, entry), { force: true });
  }

  rmSync(WORKER, { recursive: true, force: true });
  for (const path of ["src", "messages", "drizzle", "scripts/worker.mts", "tsconfig.json", "package.json"]) {
    cpSync(path, `${WORKER}/${path}`, { recursive: true });
  }
}

async function main() {
  const { demo, lan, skipBuild, port } = options();
  const url = databaseUrl(demo);
  const lanIp = lan ? lanAddress() : null;
  const appUrl = `http://${lanIp ?? "localhost"}:${port}`;

  // 只绑本机时 HOSTNAME 必须是 localhost：用 127.0.0.1 的话，语种改写（proxy rewrite 到 http://localhost/en）
  // 会被 Next 当成别的站点，页面无限重定向。
  const env: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: "production", DATABASE_URL: url, APP_URL: appUrl, PORT: String(port), HOSTNAME: lan ? "0.0.0.0" : "localhost" };
  delete env.ALLOW_LAN_HTTP;
  if (lan) env.ALLOW_LAN_HTTP = "1";
  // 演示数据里的手机号是编的，可能是别人的真号码：演示时不带发送凭据。
  if (demo) {
    delete env.WHATSAPP_ACCESS_TOKEN;
    delete env.WHATSAPP_PHONE_NUMBER_ID;
  }

  const client = await checkDatabase(url, demo);
  try {
    await checkPort(port, lanIp);
    const others = otherInstances();
    if (!skipBuild && others.length) throw new Stop(`另一个 pnpm local 正在运行（端口 ${others.join("、")}）。先停掉它，或者加 --skip-build 共用现有构建。`);
    if (skipBuild && !(existsSync(`${APP}/server.js`) && existsSync(`${WORKER}/scripts/worker.mts`))) {
      throw new Stop("还没有构建过：去掉 --skip-build。");
    }
    say(`数据库迁移（${new URL(url).pathname.slice(1)}）…`);
    try {
      // --skip-build 时用那次构建自带的迁移，和要启动的代码对得上。
      await migrate(drizzle(client), { migrationsFolder: skipBuild ? `${WORKER}/drizzle` : "drizzle" });
    } catch (e) {
      const cause = (e as Error).cause as Error | undefined;
      throw new Stop(`数据库迁移失败，没有启动任何进程：${cause?.message ?? (e as Error).message}`);
    }
  } finally {
    await client.end();
  }
  if (!skipBuild) build(env);

  mkdirSync(RUN, { recursive: true });
  const runFile = join(RUN, String(port));
  writeFileSync(runFile, String(process.pid));
  await supervise(env, () => rmSync(runFile, { force: true }), () => banner(port, lanIp, demo));
}

function banner(port: number, lanIp: string | null, demo: boolean) {
  const local = `http://localhost:${port}`;
  const lines = [
    `已启动（生产构建${demo ? "，演示数据" : ""}）。`,
    `  食客首页  ${local}`,
    `  员工登录  ${local}/login`,
    ...(lanIp
      ? [
          `  手机（同一 Wi-Fi）  http://${lanIp}:${port}   二维码指向这个地址`,
          "  注意：这个网络里的任何人都能打开订座页、点单页和员工登录页。只在信得过的 Wi-Fi 上用。",
          "  注意：员工账号只能在这台电脑上经 localhost 登录。别的设备经 http 登不上（登录 cookie 带 Secure、浏览器不保存：看似进去了，下一步就被踢回登录页）。",
          "  手机上「复制链接 / 分享」和屏幕常亮在 http 下不可用。电脑换了网络、IP 变了就重启本命令（二维码也要重打）。",
        ]
      : ["  只有这台电脑能访问。要让手机扫码：pnpm local --lan"]),
    "  停止：Ctrl-C",
  ];
  for (const line of lines) say(line);
}

/** 起网站和 worker。worker 挂了自动重启；网站挂了整个退出（多半是起不来，重启没有意义）。 */
async function supervise(env: NodeJS.ProcessEnv, cleanup: () => void, ready: () => void) {
  let stopping = false;
  let worker: ChildProcess;
  let restarts = 0;
  let restartTimer: NodeJS.Timeout | undefined;
  const gone = (child: ChildProcess) => child.exitCode !== null || child.signalCode !== null;

  const server = spawn(process.execPath, ["server.js"], { cwd: APP, env, stdio: "inherit" });

  const startWorker = () => {
    const startedAt = Date.now();
    // --import tsx 从 .local/worker 往上找到项目的 node_modules。
    worker = spawn(process.execPath, ["--import", "tsx", "scripts/worker.mts"], { cwd: WORKER, env, stdio: "inherit" });
    say(`worker 进程 ${worker.pid}`);
    worker.once("exit", (code, signal) => {
      if (stopping) return;
      restarts = Date.now() - startedAt > 60_000 ? 1 : restarts + 1;
      const wait = Math.min(30, 2 ** (restarts - 1));
      say(`worker 意外退出（${signal ?? `code ${code}`}），${wait} 秒后重启（连续第 ${restarts} 次）。`);
      restartTimer = setTimeout(startWorker, wait * 1000);
    });
  };
  startWorker();

  const stop = async (code: number) => {
    if (stopping) return;
    stopping = true;
    clearTimeout(restartTimer);
    await Promise.all(
      [server, worker].map(async (child) => {
        if (gone(child)) return;
        const exited = new Promise((resolve) => child.once("exit", resolve));
        const force = setTimeout(() => child.kill("SIGKILL"), 10_000);
        child.kill("SIGTERM");
        await exited;
        clearTimeout(force);
      }),
    );
    cleanup();
    say("已停止。");
    process.exit(code);
  };
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => void stop(0));
  server.once("exit", (code, signal) => {
    if (stopping) return;
    say(`网站进程退出了（${signal ?? `code ${code}`}），整套停掉。原因见上面的输出。`);
    void stop(1);
  });

  // 等网站能答健康检查再打印地址。
  for (let i = 0; i < 60 && !stopping; i++) {
    const ok = await fetch(`http://localhost:${env.PORT}/api/health`).then((r) => r.ok, () => false);
    if (ok) return ready();
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  if (!stopping) say("30 秒内健康检查没通过，见上面的输出。");
}

try {
  await main();
} catch (e) {
  if (!(e instanceof Stop)) throw e;
  console.error(`[local] ${e.message}`);
  process.exit(1);
}
