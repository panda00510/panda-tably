import { join } from "node:path";

/**
 * 备份 / 恢复演练（scripts/backup.mts、scripts/restore-check.mts）用到的纯函数：文件命名、保留策略、pg 命令行参数。
 * 不碰文件系统、不读环境变量，方便单测。连接信息一律走 PG* 环境变量传给 pg_dump / pg_restore，
 * 不放进命令行参数（参数在 ps / 任务管理器里别人看得见，密码不能出现在那里）。
 */

/** `<库名>_<UTC 时间>.dump`，例如 panda_tably_20261221T103015Z.dump。字典序 = 时间序。 */
export function backupFileName(dbName: string, now: Date): string {
  const stamp = now.toISOString().replace(/\.\d{3}Z$/, "Z").replace(/[-:]/g, "");
  return `${dbName}_${stamp}.dump`;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const backupPattern = (dbName: string) => new RegExp(`^${escapeRe(dbName)}_\\d{8}T\\d{6}Z\\.dump$`);

/** 目录里属于这个库的备份文件，新的在前。别的文件（含 .partial 半成品、手工放进去的东西）一律不算。 */
export function listBackups(files: readonly string[], dbName: string): string[] {
  const re = backupPattern(dbName);
  return files.filter((f) => re.test(f)).sort().reverse();
}

/** 保留最近 keep 份，返回该删的文件名。keep 必须是 ≥1 的整数，否则抛错（宁可报错也不要把备份删光）。 */
export function selectPrunable(files: readonly string[], dbName: string, keep: number): string[] {
  if (!Number.isInteger(keep) || keep < 1) throw new Error("保留份数必须是 ≥1 的整数");
  return listBackups(files, dbName).slice(keep);
}

export type PgTarget = { env: Record<string, string>; dbName: string };

/** 从连接串拆出 PG* 环境变量和库名。`dbOverride` 用来指向同一台服务器上的另一个库（恢复演练的临时库）。 */
export function pgTarget(connectionString: string, dbOverride?: string): PgTarget {
  const u = new URL(connectionString);
  const dbName = dbOverride ?? decodeURIComponent(u.pathname.replace(/^\//, ""));
  if (!dbName) throw new Error("连接串里没有库名");
  const env: Record<string, string> = { PGHOST: decodeURIComponent(u.hostname), PGDATABASE: dbName };
  if (u.port) env.PGPORT = u.port;
  if (u.username) env.PGUSER = decodeURIComponent(u.username);
  if (u.password) env.PGPASSWORD = decodeURIComponent(u.password);
  const sslmode = u.searchParams.get("sslmode");
  if (sslmode) env.PGSSLMODE = sslmode;
  return { env, dbName };
}

/** 换掉连接串里的库名（用于连到临时库）。 */
export function withDatabase(connectionString: string, dbName: string): string {
  const u = new URL(connectionString);
  u.pathname = `/${encodeURIComponent(dbName)}`;
  return u.toString();
}

/** 自定义格式（-Fc，pg_restore 能选择性恢复、默认压缩）。不带属主和权限：恢复到别的服务器 / 别的角色名也能成功。 */
export const pgDumpArgs = (file: string) => ["-Fc", "--no-owner", "--no-acl", "-f", file];
export const pgRestoreArgs = (dbName: string, file: string) => ["--no-owner", "--no-acl", "--exit-on-error", "-d", dbName, file];

/** pg 客户端工具的完整路径：设了 PG_BIN_DIR 就用它（Windows 装在 C:\Program Files\PostgreSQL\18\bin 且不在 PATH 里），否则交给 PATH。 */
export function pgBinary(name: "pg_dump" | "pg_restore", binDir: string | undefined, platform: string = process.platform): string {
  const exe = platform === "win32" ? `${name}.exe` : name;
  return binDir ? join(binDir, exe) : exe;
}

/** 恢复演练的临时库名；前缀固定，清理时只会删以它开头的库。 */
export const TEMP_DB_PREFIX = "restorecheck_";
export const tempDbName = (now: Date) => `${TEMP_DB_PREFIX}${now.toISOString().replace(/\.\d{3}Z$/, "").replace(/[-:T]/g, "")}`;

export type CountDiff = { table: string; source: number | null; restored: number | null };

/**
 * 比对行数。strict（默认）要求每张表相等。lenient 用于几小时前的备份：源库之后照常增删（购物车行下单即删、
 * 过期会话会清掉），业务表行数两个方向都可能对不上，所以只查缺表，外加迁移记录表行数一致。
 * 任何一边缺表都算不一致。返回不一致的表（空数组 = 通过）。
 */
export function diffCounts(source: ReadonlyMap<string, number>, restored: ReadonlyMap<string, number>, lenient = false): CountDiff[] {
  const tables = [...new Set([...source.keys(), ...restored.keys()])].sort();
  const out: CountDiff[] = [];
  for (const table of tables) {
    const s = source.get(table) ?? null;
    const r = restored.get(table) ?? null;
    const ok = s !== null && r !== null && (r === s || (lenient && table !== "drizzle.__drizzle_migrations"));
    if (!ok) out.push({ table, source: s, restored: r });
  }
  return out;
}
