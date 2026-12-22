import { expect, test } from "vitest";
import { pageOfStaff, STAFF_PAGE_SIZE } from "./staff-filter";

const rows = Array.from({ length: 230 }, (_, i) => ({ name: `Staff ${i}`, email: `s${i}@example.test`, branchName: i % 2 ? "牛车水店" : "Tanjong Pagar" }));

test("一页 50 条，页码越界时夹在范围内", () => {
  expect(pageOfStaff(rows, "", 1)).toMatchObject({ total: 230, page: 1, pages: 5 });
  expect(pageOfStaff(rows, "", 1).rows).toHaveLength(STAFF_PAGE_SIZE);
  expect(pageOfStaff(rows, "", 99).rows).toHaveLength(30);
  expect(pageOfStaff(rows, "", 0).page).toBe(1);
});

test("按姓名、邮箱、门店搜，多个词要都中，不分大小写", () => {
  expect(pageOfStaff(rows, "S7@EXAMPLE", 1).rows.map((r) => r.name)).toEqual(["Staff 7"]);
  expect(pageOfStaff(rows, "牛车水 s11@", 1).total).toBe(1);
  expect(pageOfStaff(rows, "tanjong staff 228", 1).total).toBe(1);
  expect(pageOfStaff(rows, "nobody", 3)).toMatchObject({ total: 0, page: 1, pages: 1 });
});
