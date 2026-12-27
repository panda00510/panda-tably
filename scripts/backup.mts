// 数据库备份：pg_dump -Fc → <目录>/<库名>_<UTC 时间>.dump，然后只保留最近 N 份。启动：pnpm backup [--dir <目录>] [--keep <份数>]
// 目录默认 BACKUP_DIR（再默认 ./backups），份数默认 BACKUP_KEEP（再默认 14）；pg_dump 不在 PATH 里时设 PG_BIN_DIR。
// 连接串只来自 DATABASE_URL，通过 PG* 环境变量交给 pg_dump，不进命令行参数，也不会被打印。
// 退出码：0 成功；1 备份失败（pg_dump 报错 / 目标文件已存在 / 写盘失败）；2 配置或参数有误。
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { backupFileName, pgBinary, pgDumpArgs, pgTarget, selectPrunable } from "@/lib/backup";
import { EnvError, getEnv } from "@/lib/env";

class UsageError extends Error {}

function run(file: string, args: string[], env: Record<string, string>): Promise<{ code: number | null; stderr: string }> {
  return new Promise((resolveRun, reject) => {
    const child = spawn(file, args, { env: { ...process.env, ...env }, stdio: ["ignore", "inherit", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
    child.on("error", reject);
    child.on("close", (code) => resolveRun({ code, stderr }));
  });
}

async function main() {
  let env;
  try {
    env = getEnv();
  } catch (e) {
    throw new UsageError(e instanceof EnvError ? e.message : String(e));
  }
  const { values } = parseArgs({ options: { dir: { type: "string" }, keep: { type: "string" } }, strict: true });
  const dir = resolve(values.dir ?? env.BACKUP_DIR ?? "backups");
  const keep = values.keep === undefined ? env.BACKUP_KEEP : Number(values.keep);
  if (!Number.isInteger(keep) || keep < 1) throw new UsageError("--keep 必须是 ≥1 的整数");

  const { env: pgEnv, dbName } = pgTarget(env.DATABASE_URL);
  // 备份里有客人手机号和员工密码哈希：新建的目录和文件只有属主能读（pg_dump 子进程跟着这个 umask；和 docker/backup.sh 一样）。Windows 上无效。
  process.umask(0o077);
  mkdirSync(dir, { recursive: true });
  const target = join(dir, backupFileName(dbName, new Date()));
  const partial = `${target}.partial`;
  // 不覆盖：同一秒内重复执行、或者有人手工放了同名文件，都直接报错，绝不悄悄改写一份已有的备份。
  if (existsSync(target) || existsSync(partial)) throw new Error(`目标文件已存在，拒绝覆盖：${target}`);

  // 先写 .partial，成功后改名：备份目录里永远只有完整的 .dump，半截文件不会被误当成好备份、也不会算进保留份数。
  let result;
  try {
    result = await run(pgBinary("pg_dump", env.PG_BIN_DIR), pgDumpArgs(partial), pgEnv);
  } catch (e) {
    rmSync(partial, { force: true });
    const missing = (e as NodeJS.ErrnoException).code === "ENOENT";
    throw new Error(missing ? "找不到 pg_dump：安装 PostgreSQL 客户端工具并加入 PATH，或设置 PG_BIN_DIR（例如 C:\\Program Files\\PostgreSQL\\18\\bin）" : `无法启动 pg_dump：${(e as Error).message}`);
  }
  if (result.code !== 0 || !existsSync(partial) || statSync(partial).size === 0) {
    rmSync(partial, { force: true });
    throw new Error(`pg_dump 失败（退出码 ${result.code}）：${result.stderr.trim() || "没有错误输出"}`);
  }
  renameSync(partial, target);

  const doomed = selectPrunable(readdirSync(dir), dbName, keep);
  for (const name of doomed) rmSync(join(dir, name), { force: true });
  console.log(`备份完成：${target}（${(statSync(target).size / 1024).toFixed(0)} KB）；保留最近 ${keep} 份，清理 ${doomed.length} 份旧备份`);
}

try {
  await main();
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exitCode = e instanceof UsageError || (e as NodeJS.ErrnoException).code === "ERR_PARSE_ARGS_UNKNOWN_OPTION" ? 2 : 1;
}
