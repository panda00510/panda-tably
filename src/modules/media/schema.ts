import { sql } from "drizzle-orm";
import { check, customType, integer, pgTable, primaryKey, text } from "drizzle-orm/pg-core";
import { brandScope, timestamps } from "@/lib/db/columns";

const bytea = customType<{ data: Buffer }>({ dataType: () => "bytea" });

/**
 * 上传的图片（D30）：服务端重新编码过的 WebP，主键是内容哈希，所以同一张图只存一份、地址可以永久缓存。
 * ponytail: 图片进数据库，随 pg_dump 一起备份；上千张或要做多尺寸时换对象存储，只改本模块和 /media 路由。
 */
export const mediaAssets = pgTable(
  "media_assets",
  {
    ...brandScope,
    hash: text("hash").notNull(),
    data: bytea("data").notNull(),
    byteSize: integer("byte_size").notNull(),
    width: integer("width").notNull(),
    height: integer("height").notNull(),
    ...timestamps,
  },
  (t) => [primaryKey({ columns: [t.brandId, t.hash] }), check("media_assets_hash_hex", sql`${t.hash} ~ '^[0-9a-f]{64}$'`)],
);
