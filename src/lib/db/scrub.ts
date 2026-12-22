import { PgPreparedQuery } from "drizzle-orm/pg-core";

/*
 * 查询失败时，drizzle 的错误信息里带着整组 SQL 参数（桌码、会话哈希、邮箱、IP、手机号、姓名），
 * pg 的 detail 里带着撞约束的值（"Key (phone)=(+65…) already exists."），而 Next 和我们自己都会把错误打进日志。
 * 在错误产生的地方一次性抹掉：保留 SQL 文本、Postgres 错误码、约束名、调用栈，丢掉一切取值。
 * 错误对象还是原来那个（只改字段），所以读 `cause.code` / `cause.constraint` 的代码照常工作。
 */

type Scrubbable = Error & { params?: unknown; query?: unknown; code?: unknown; detail?: unknown; where?: unknown; internalQuery?: unknown };

/** 改 message 时连 stack 里的那一份一起改（stack 是带着原 message 生成的）。 */
function rewrite(error: Error, message: string) {
  const old = error.message;
  if (old === message) return;
  const stack = error.stack;
  error.message = message;
  if (stack === undefined) return;
  error.stack = stack.includes(old)
    ? stack.replace(old, () => message)
    : [`${error.name}: ${message}`, ...stack.split("\n").filter((l) => /^\s+at /.test(l))].join("\n");
}

function scrubPgError(error: Scrubbable) {
  if (typeof error.detail === "string") {
    // 只留列名：Key (brand_id, phone)=(…)。其他写法（Failing row contains (…)、Token "…" is invalid）整个丢掉。
    const key = /^Key \(([\s\S]*?)\)=\(/.exec(error.detail);
    error.detail = key ? `Key (${key[1]})=(…)` : undefined;
  }
  if (error.where !== undefined) error.where = undefined; // JSON 上下文会带整行内容
  if (error.internalQuery !== undefined) error.internalQuery = undefined;
  // 22 类（数据格式）的 message 会引用原值：invalid input syntax for type integer: "abc"。
  if (typeof error.code === "string" && error.code.startsWith("22")) rewrite(error, error.message.replace(/"[\s\S]*"/, '"…"'));
}

/** 就地抹掉一个数据库错误里的取值；别的错误原样返回。 */
export function scrubDbError<T>(error: T): T {
  if (!(error instanceof Error)) return error;
  const e = error as Scrubbable;
  if (Array.isArray(e.params) && typeof e.query === "string") {
    rewrite(e, `Failed query: ${e.query}\nparams: [${e.params.length} redacted]`);
    e.params = [];
    scrubDbError(e.cause);
  } else scrubPgError(e);
  return error;
}

const PATCHED = Symbol.for("panda-tably.db-errors-scrubbed");

/**
 * 装在 drizzle 所有查询（含事务里的、begin / commit）都要走的一个方法上，只装一次。
 * drizzle 升级后这个方法改了名会在这里直接抛错，scrub.test.ts 也会失败。
 */
export function installDbErrorScrubbing() {
  const proto = PgPreparedQuery.prototype as unknown as Record<string | symbol, unknown>;
  if (proto[PATCHED]) return;
  const run = proto.queryWithCache as (...args: unknown[]) => Promise<unknown>;
  if (typeof run !== "function") throw new Error("drizzle 的 queryWithCache 不见了：数据库错误脱敏需要重新接上（src/lib/db/scrub.ts）");
  proto.queryWithCache = function (this: unknown, ...args: unknown[]) {
    return run.apply(this, args).catch((error: unknown) => {
      throw scrubDbError(error);
    });
  };
  proto[PATCHED] = true;
}
