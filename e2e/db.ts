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
