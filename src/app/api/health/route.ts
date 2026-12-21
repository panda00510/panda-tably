import { connection } from "next/server";
import { sql } from "drizzle-orm";
import { db } from "@/lib/db";

// 存活 + 数据库连通检查，给容器 healthcheck / 负载均衡用。只回 200 {"status":"ok"} 或 503 {"status":"error"}，
// 不带版本、主机名、错误详情（详情只进服务端日志）。必须是动态的：每次真的去问一次数据库。
export async function GET() {
  await connection();
  const headers = { "Cache-Control": "no-store" };
  let timer: NodeJS.Timeout | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error("db ping timed out")), 3_000)));
    await Promise.race([db.execute(sql`select 1`), timeout]);
    return Response.json({ status: "ok" }, { headers });
  } catch (e) {
    console.error("[health] 数据库检查失败：", e instanceof Error ? e.message : e);
    return Response.json({ status: "error" }, { status: 503, headers });
  } finally {
    clearTimeout(timer);
  }
}
