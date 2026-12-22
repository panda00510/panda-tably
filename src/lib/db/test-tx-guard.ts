// Vitest 专用（vitest.config.mts 的 setupFiles，生产代码不引用）：事务回调里再向连接池要连接，直接判失败。
// 事务自己已经占着一个连接；再要一个，并发一到连接池上限（默认 10）就全员互相等待，整站卡住（M8.1）。
// tx.select / tx.transaction（保存点）走的是已经借出的那个连接，不经过连接池，不受影响。
// 只改 pg / drizzle 的原型，不导入应用代码：有的测试要先改 DATABASE_URL 再建连接池。
import { AsyncLocalStorage } from "node:async_hooks";
import { NodePgSession } from "drizzle-orm/node-postgres";
import { PgDatabase, PgTransaction } from "drizzle-orm/pg-core";
import { Client, Pool } from "pg";
import { afterEach } from "vitest";

type Method = (this: unknown, ...args: unknown[]) => unknown;
const scope = new AsyncLocalStorage<{ open: boolean }>();
const inTransaction = () => scope.getStore()?.open === true;
let leaks: string[] = [];

/** 抛错；同时记下来，业务代码把异常吞掉也照样判失败（afterEach）。 */
function fail(message: string): never {
  const error = new Error(message);
  leaks.push(error.stack ?? error.message);
  throw error;
}

const OTHER_CONNECTION = "事务里又向连接池要连接：把当前事务（tx / Executor）传给被调用的函数";

function patch(target: object, method: string, wrap: (original: Method) => Method) {
  const proto = target as Record<string, Method>;
  proto[method] = wrap(proto[method]!);
}

// pool.query 内部也走 this.connect，拦这一处就不会漏。
patch(Pool.prototype, "connect", (connect) => function (...args) {
  if (inTransaction()) fail(OTHER_CONNECTION);
  return connect.apply(this, args);
});

// db.select() 这类是惰性的，等到真正连库时调用栈里已经没有业务代码了：在发起处再拦一道，报错才指得出是谁。
for (const method of ["select", "selectDistinct", "insert", "update", "delete", "execute"]) {
  patch(PgDatabase.prototype, method, (original) => function (...args) {
    if (inTransaction() && !(this instanceof PgTransaction)) fail(OTHER_CONNECTION);
    return original.apply(this, args);
  });
}

patch(NodePgSession.prototype, "transaction", (transaction) => function (run, config) {
  return transaction.call(
    this,
    async (tx: unknown) => {
      const current = { open: true };
      try {
        return await scope.run(current, () => (run as (tx: unknown) => Promise<unknown>)(tx));
      } finally {
        current.open = false; // 回调结束后还挂着的定时器 / Promise 不算。
      }
    },
    config,
  );
});

// 一个事务只有一个连接：在上面 Promise.all 并发发查询，pg 9 起不支持；某一条失败时，剩下的还可能落到已经归还的连接上。
const running = new WeakSet<object>();
patch(Client.prototype, "query", (query) => function (...args) {
  if (!inTransaction()) return query.apply(this, args);
  const client = this as object;
  if (running.has(client)) fail("同一个事务连接上并发发查询：在事务里逐条 await，不要 Promise.all");
  running.add(client);
  return (query.apply(this, args) as Promise<unknown>).finally(() => running.delete(client));
});

afterEach(() => {
  const found = leaks;
  leaks = [];
  if (found.length > 0) throw new Error(`事务用法有 ${found.length} 处问题：\n${found[0]}`);
});
