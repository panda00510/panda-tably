import { expect, test } from "vitest";
import { decidePath, STAFF_ROLES, type StaffRole } from "@/modules/auth";
import en from "../../../messages/en.json";
import zh from "../../../messages/zh.json";
import { extraPages, matchesQuery, navSections, SEARCH_WORDS, workspaceOf, type NavLabel, type Workspace } from "./nav";

const actor = (role: StaffRole) => ({ id: 1, role, branchId: role === "hq_admin" ? null : 7 });
const workspaces: Workspace[] = [{ kind: "hq" }, { kind: "branch", id: 7 }];
const pages = (role: StaffRole) =>
  workspaces
    .filter((w) => w.kind === "branch" || role === "hq_admin")
    .flatMap((w) => [...navSections(w, role).flatMap((s) => s.items), ...extraPages(w, role)]);

test.each(STAFF_ROLES)("%s 看得到的每个链接都打得开", (role) => {
  expect(pages(role).length).toBeGreaterThan(0);
  for (const page of pages(role)) expect(decidePath(page.href, actor(role)).kind, page.href).toBe("allow");
});

test("分店员工只有现场页面，没有任何设置页", () => {
  expect(pages("branch_staff").map((p) => p.label)).toEqual(["overview", "reservations", "kitchen", "menu"]);
  expect(navSections({ kind: "hq" }, "branch_manager")).toEqual([]);
});

test("经理比员工多出设置页和开店清单", () => {
  const manager = pages("branch_manager").map((p) => p.label);
  expect(manager).toEqual(expect.arrayContaining(["openingHours", "specialDates", "bookingRules", "tables", "taxRules", "staff", "setup", "qrCodes"]));
  expect(manager).not.toContain("branches");
});

test("中英文的菜单名都在搜索词里", () => {
  for (const label of Object.keys(SEARCH_WORDS) as NavLabel[]) {
    for (const messages of [en, zh]) expect(matchesQuery(messages.StaffShell[label], SEARCH_WORDS[label]), `${label}: ${messages.StaffShell[label]}`).toBe(true);
  }
});

test("搜索：每个词都要中，门店名也能一起搜", () => {
  expect(matchesQuery("营业 牛车水", "Opening hours", "牛车水店", SEARCH_WORDS.openingHours)).toBe(true);
  expect(matchesQuery("tax chinatown", "税费", "Chinatown", SEARCH_WORDS.taxRules)).toBe(true);
  expect(matchesQuery("tax orchard", "税费", "Chinatown", SEARCH_WORDS.taxRules)).toBe(false);
});

test("工作区由地址决定", () => {
  expect(workspaceOf("/branch/12/settings/tax")).toEqual({ kind: "branch", id: 12 });
  expect(workspaceOf("/hq/members")).toEqual({ kind: "hq" });
});
