import { Client } from "pg";
import { E2E_DATABASE_URL } from "./env";

/** 桌贴二维码里的 token：二维码就是 /t/<token> 的图片，真人用手机扫；测试里直接从 e2e 库读，等价于「扫了码」。 */
export async function qrTokenOf(branchId: number, tableCode: string): Promise<string> {
  const db = new Client({ connectionString: E2E_DATABASE_URL });
  await db.connect();
  try {
    const { rows } = await db.query<{ qr_token: string }>("select qr_token from dining_tables where branch_id = $1 and code = $2", [branchId, tableCode]);
    if (!rows[0]) throw new Error(`e2e 库里没有桌 ${tableCode}`);
    return rows[0].qr_token;
  } finally {
    await db.end();
  }
}

/** 在 e2e 库上跑一条语句（断言落库结果、造「慢」用的锁）。 */
export async function query<T extends Record<string, unknown>>(text: string, values: unknown[] = []): Promise<T[]> {
  const db = new Client({ connectionString: E2E_DATABASE_URL });
  await db.connect();
  try {
    return (await db.query(text, values)).rows as T[];
  } finally {
    await db.end();
  }
}

/** 锁住一张表跑 fn：读它的请求全部卡住，用来看慢响应时页面显示什么。fn 结束（或出错）就放开。 */
export async function whileLocked(table: "menu_items" | "reservations", fn: () => Promise<void>): Promise<void> {
  const db = new Client({ connectionString: E2E_DATABASE_URL });
  await db.connect();
  try {
    await db.query("begin");
    await db.query(`lock table ${table} in access exclusive mode`);
    await fn();
  } finally {
    await db.query("rollback");
    await db.end();
  }
}

/** 建一个会员（没有预订）：给「匿名化」用例用。手机号随机，避开别的用例。 */
export async function insertMember(name: string, phone: string): Promise<number> {
  const db = new Client({ connectionString: E2E_DATABASE_URL });
  await db.connect();
  try {
    const { rows } = await db.query<{ id: number }>("insert into members (phone, name, locale) values ($1, $2, 'en') returning id", [phone, name]);
    return rows[0]!.id;
  } finally {
    await db.end();
  }
}

export async function memberRow(id: number): Promise<{ name: string; phone: string; anonymised_at: Date | null } | undefined> {
  const db = new Client({ connectionString: E2E_DATABASE_URL });
  await db.connect();
  try {
    const { rows } = await db.query<{ name: string; phone: string; anonymised_at: Date | null }>("select name, phone, anonymised_at from members where id = $1", [id]);
    return rows[0];
  } finally {
    await db.end();
  }
}
