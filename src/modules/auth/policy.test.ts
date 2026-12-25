import { describe, expect, test } from "vitest";
import { canAccessBranch, decidePath, hasRole, landingPath, safeNextPath, type Actor } from "./policy";

const admin: Actor = { id: 1, role: "hq_admin", branchId: null };
const manager: Actor = { id: 2, role: "branch_manager", branchId: 10 };
const staff: Actor = { id: 3, role: "branch_staff", branchId: 20 };

describe("roles and branch access", () => {
  test("role ranking", () => {
    expect(hasRole(admin, "branch_manager")).toBe(true);
    expect(hasRole(manager, "branch_manager")).toBe(true);
    expect(hasRole(staff, "branch_manager")).toBe(false);
    expect(hasRole(manager, "hq_admin")).toBe(false);
  });

  test("HQ admin sees every branch; others only their own", () => {
    expect(canAccessBranch(admin, 10)).toBe(true);
    expect(canAccessBranch(admin, 999)).toBe(true);
    expect(canAccessBranch(manager, 10)).toBe(true);
    expect(canAccessBranch(manager, 20)).toBe(false);
    expect(canAccessBranch(staff, 10)).toBe(false);
  });

  test("landing page per role", () => {
    expect(landingPath(admin)).toBe("/hq");
    expect(landingPath(manager)).toBe("/branch/10");
  });
});

describe("decidePath", () => {
  test.each([
    // [路径, 谁, 期望]
    ["/", null, "public"],
    ["/book/chinatown", null, "public"],
    ["/hq", null, "login"],
    ["/hq/menu", null, "login"],
    ["/branch/10", null, "login"],
    ["/login", null, "allow"],
    ["/hq", admin, "allow"],
    ["/hq/staff", admin, "allow"],
    ["/hq", manager, "forbidden"],
    // 会员页（M5.1）：手机号是个人信息，只有总部管理员能看
    ["/hq/members", null, "login"],
    ["/hq/members", admin, "allow"],
    ["/hq/members", manager, "forbidden"],
    ["/hq/members", staff, "forbidden"],
    ["/hq/members/12", manager, "forbidden"],
    ["/hq/members/12", staff, "forbidden"],
    ["/hq/members/12", admin, "allow"],
    ["/hq", staff, "forbidden"],
    ["/branch/10", manager, "allow"],
    ["/branch/10/tables", manager, "allow"],
    ["/branch/20", manager, "forbidden"],
    ["/branch/20/tables", manager, "forbidden"],
    ["/branch/10", staff, "forbidden"],
    ["/branch/20", admin, "allow"],
    ["/branch/abc", manager, "forbidden"],
    ["/branch/-1", manager, "forbidden"],
    ["/branch/10.5", manager, "forbidden"],
    ["/branch/10/settings/hours", manager, "allow"],
    ["/branch/20/settings/hours", staff, "forbidden"], // 员工自己的门店，但设置页只给经理
    ["/branch/20", staff, "allow"],
    ["/branch/10/settings/hours", admin, "allow"],
    ["/branch/20/settings/hours", manager, "forbidden"], // 别的门店
    ["/branch/10/settings/booking-rules", manager, "allow"],
    ["/branch/10/settings/special-dates", admin, "allow"],
    ["/branch/20/settings/booking-rules", staff, "forbidden"],
    ["/branch/20/settings/special-dates", staff, "forbidden"],
    ["/hqx", null, "public"], // 只是前缀相似，不是后台路径
    ["/branches", null, "public"],
  ] as const)("%s as %o → %s", (path, actor, kind) => {
    expect(decidePath(path, actor).kind).toBe(kind);
  });

  test("signed-in staff hitting /login or bare /branch go back to their workspace", () => {
    expect(decidePath("/login", manager)).toEqual({ kind: "redirect", to: "/branch/10" });
    expect(decidePath("/branch", staff)).toEqual({ kind: "redirect", to: "/branch/20" });
    expect(decidePath("/login", admin)).toEqual({ kind: "redirect", to: "/hq" });
  });
});

describe("safeNextPath", () => {
  test.each([
    ["/branch/10", "/branch/10"],
    ["/hq?tab=menu", "/hq?tab=menu"],
    ["https://evil.example/phish", null],
    ["//evil.example", null],
    ["/\\evil.example", null],
    ["javascript:alert(1)", null],
    // 开头看着是站内路径，解析（消掉点段、丢掉制表符和换行、反斜杠当斜杠）之后以 // 开头 = 跳到别的域名。
    ["/..//evil.example/hq", null],
    ["/.//evil.example/hq", null],
    ["/a/..//evil.example", null],
    ["/%2e%2e//evil.example/hq", null],
    ["/%2E//evil.example", null],
    ["/..\\/evil.example", null],
    ["/.\\\\evil.example", null],
    ["/..\t//evil.example", null],
    ["/.\n.//evil.example", null],
    ["/\t/evil.example", null],
    ["/\r\n/evil.example", null],
    ["/hq//menu", "/hq//menu"],
    ["/branch/10?next=//evil.example", "/branch/10?next=//evil.example"],
    ["", null],
    [null, null],
  ])("%s → %s", (input, expected) => {
    expect(safeNextPath(input)).toBe(expected);
  });
});
