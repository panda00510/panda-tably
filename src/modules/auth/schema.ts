import { sql } from "drizzle-orm";
import { boolean, check, index, integer, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { brandScope, timestamps } from "@/lib/db/columns";
import { branches } from "@/modules/branches/schema";

export const STAFF_ROLES = ["hq_admin", "branch_manager", "branch_staff"] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];

export const staffUsers = pgTable(
  "staff_users",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    ...brandScope,
    email: text("email").notNull(), // 存小写去空格后的值
    name: text("name").notNull(),
    passwordHash: text("password_hash").notNull(),
    role: text("role").$type<StaffRole>().notNull(),
    // 总部管理员不挂门店；分店经理和员工必须挂一家门店。有员工的门店不能直接删除。
    branchId: integer("branch_id").references(() => branches.id, { onDelete: "restrict" }),
    locale: text("locale").notNull().default("en"),
    isActive: boolean("is_active").notNull().default(true),
    lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("staff_users_brand_email_uq").on(t.brandId, t.email),
    check("staff_users_role_valid", sql`${t.role} IN ('hq_admin', 'branch_manager', 'branch_staff')`),
    check("staff_users_role_branch", sql`(${t.role} = 'hq_admin') = (${t.branchId} IS NULL)`),
  ],
);

/** 登录会话。只存 token 的 SHA-256，数据库泄露也拿不到可用的 cookie。 */
export const staffSessions = pgTable(
  "staff_sessions",
  {
    tokenHash: text("token_hash").primaryKey(),
    staffId: integer("staff_id")
      .notNull()
      .references(() => staffUsers.id, { onDelete: "cascade" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("staff_sessions_staff_idx").on(t.staffId)],
);

/** 登录失败记录，用于防暴力破解（按「邮箱 + IP」、IP、邮箱三种口径计数，见 service.ts 的 login）。 */
export const loginFailures = pgTable(
  "login_failures",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    email: text("email").notNull(),
    ip: text("ip").notNull(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("login_failures_email_at_idx").on(t.email, t.at), index("login_failures_ip_at_idx").on(t.ip, t.at)],
);
