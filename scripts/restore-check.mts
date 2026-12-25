// 恢复演练：把最新一份备份恢复到一个临时库，核对每张表的行数与源库一致，然后把临时库删掉。启动：pnpm backup:check [--dir <目录>] [--lenient]
// 默认要求行数完全相等，所以最好紧接在 `pnpm backup` 之后跑；备份是几小时前的就加 --lenient（只查缺表和迁移记录，不比业务表行数）。
// 临时库建在 DATABASE_URL 指向的同一台服务器上（要求该账号有 CREATEDB 权限），名字固定以 restorecheck_ 开头，只会删自己建的那一个。源库只读。
// 退出码：0 一致；1 不一致或恢复失败；2 配置 / 参数有误。
import { spawn } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { Client } from "pg";
import { diffCounts, listBackups, pgBinary, pgRestoreArgs, pgTarget, tempDbName, TEMP_DB_PREFIX, withDatabase } from "@/lib/backup";
import { EnvError, getEnv } from "@/lib/env";

class UsageError extends Error {}

/** 每张表的 count(*)：public 里的全部业务表 + drizzle 迁移记录表。 */
async function countRows(url: string): Promise<Map<string, number>> {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    const { rows } = await client.query<{ schema: string; name: string }>(
      `select table_schema as schema, table_name as name from information_schema.tables
        where table_type = 'BASE TABLE' and (table_schema = 'public' or (table_schema = 'drizzle' and table_name = '__drizzle_migrations'))`,
    );
    const counts = new Map<string, number>();
    for (const { schema, name } of rows) {
      const res = await client.query<{ n: string }>(`select count(*) as n from ${client.escapeIdentifier(schema)}.${client.escapeIdentifier(name)}`);
      counts.set(`${schema}.${name}`, Number(res.rows[0]?.n));
    }
    return counts;
  } finally {
    await client.end();
  }
}

function restore(file: string, dbName: string, binDir: string | undefined, pgEnv: Record<string, string>): Promise<void> {
  return new Promise((resolveRun, reject) => {
    const child = spawn(pgBinary("pg_restore", binDir), pgRestoreArgs(dbName, file), { env: { ...process.env, ...pgEnv }, stdio: ["ignore", "inherit", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
    child.on("error", (e) =>
      reject(new Error((e as NodeJS.ErrnoException).code === "ENOENT" ? "找不到 pg_restore：加入 PATH，或设置 PG_BIN_DIR" : `无法启动 pg_restore：${e.message}`)),
    );
    child.on("close", (code) => (code === 0 ? resolveRun() : reject(new Error(`pg_restore 失败（退出码 ${code}）：${stderr.trim() || "没有错误输出"}`))));
  });
}

async function main() {
  let env;
  try {
    env = getEnv();
  } catch (e) {
    throw new UsageError(e instanceof EnvError ? e.message : String(e));
  }
  const { values } = parseArgs({ options: { dir: { type: "string" }, lenient: { type: "boolean", default: false } }, strict: true });
  const dir = resolve(values.dir ?? env.BACKUP_DIR ?? "backups");
  if (!existsSync(dir)) throw new Error(`备份目录不存在：${dir}`);

  const { dbName: sourceDb } = pgTarget(env.DATABASE_URL);
  const newest = listBackups(readdirSync(dir), sourceDb)[0];
  if (!newest) throw new Error(`${dir} 里没有 ${sourceDb} 的备份（先跑 pnpm backup）`);
  const file = join(dir, newest);
  console.log(`恢复演练：${file}（${(statSync(file).size / 1024).toFixed(0)} KB）`);

  const tmp = tempDbName(new Date());
  if (!tmp.startsWith(TEMP_DB_PREFIX) || tmp === sourceDb) throw new Error("临时库名异常，中止");
  const admin = new Client({ connectionString: env.DATABASE_URL });
  await admin.connect();
  let created = false;
  try {
    await admin.query(`create database ${admin.escapeIdentifier(tmp)}`);
    created = true;
    await restore(file, tmp, env.PG_BIN_DIR, pgTarget(env.DATABASE_URL, tmp).env);
    const [source, restored] = await Promise.all([countRows(env.DATABASE_URL), countRows(withDatabase(env.DATABASE_URL, tmp))]);
    const bad = diffCounts(source, restored, values.lenient);
    if (bad.length > 0) {
      const show = (n: number | null) => (n === null ? "（没有这张表）" : String(n));
      throw new Error(`行数不一致（${bad.length} 张表）：\n${bad.map((d) => `  - ${d.table}：源库 ${show(d.source)}，恢复后 ${show(d.restored)}`).join("\n")}`);
    }
    const rows = [...restored.values()].reduce((a, b) => a + b, 0);
    console.log(`恢复演练通过：${restored.size} 张表、共 ${rows} 行，与源库${values.lenient ? "相符（宽松模式：表齐全、迁移记录一致，业务表行数没有比对）" : "完全一致"}`);
  } finally {
    // 无论成败都删掉临时库；删不掉要说出来，免得留下一个占磁盘的库。
    if (created) {
      try {
        await admin.query(`drop database if exists ${admin.escapeIdentifier(tmp)} with (force)`);
      } catch (e) {
        console.error(`临时库 ${tmp} 没能删除，请手工 drop database：${(e as Error).message}`);
        process.exitCode = 1;
      }
    }
    await admin.end();
  }
}

try {
  await main();
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exitCode = e instanceof UsageError || (e as NodeJS.ErrnoException).code === "ERR_PARSE_ARGS_UNKNOWN_OPTION" ? 2 : 1;
}
