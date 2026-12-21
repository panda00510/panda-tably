import { index, integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { brandScope } from "@/lib/db/columns";
import { staffUsers } from "@/modules/auth/schema";

/**
 * 审计日志（M6.3 起）：谁在什么时候对什么做了敏感操作。**只记标识和数量，不记任何个人信息**
 * （姓名、手机号、备注一律不进 meta）。目前只有 `member.anonymise`；以后别的敏感操作（停用员工等）可以复用。
 * 员工账号被删时 actor 置空而不是级联删除：审计记录比账号活得久。
 */
export const auditLog = pgTable(
  "audit_log",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    ...brandScope,
    actorStaffId: integer("actor_staff_id").references(() => staffUsers.id, { onDelete: "set null" }),
    /** 如 "member.anonymise"。 */
    action: text("action").notNull(),
    /** 对象类型，如 "member"。 */
    targetType: text("target_type").notNull(),
    targetId: integer("target_id"),
    /** 只放数字和固定枚举（比如清理了几条预订）。 */
    meta: jsonb("meta").$type<Record<string, number | boolean | string>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("audit_log_created_idx").on(t.brandId, t.createdAt), index("audit_log_target_idx").on(t.targetType, t.targetId)],
);
