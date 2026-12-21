import { describe, expect, test } from "vitest";
import { BOM } from "@/lib/csv";
import { buildDashboard, type BranchRef, type Raw } from "./compose";
import { exportCsv, exportFilename, exportRows, type ExportLabels } from "./export";
import { resolveRange } from "./range";

const range = resolveRange({ range: "custom", from: "2026-12-16", to: "2026-12-17" }, "2026-12-17");
const A: BranchRef = { id: 1, name: "Orchard", timeZone: "Asia/Singapore", isActive: true };
const B: BranchRef = { id: 2, name: "=SUM(1+1)", timeZone: "Asia/Tokyo", isActive: false };
const none = (): Raw => ({ revenue: [], charges: [], bookings: [], sessions: [], tables: new Map() });
const labels = Object.fromEntries(
  ["day", "branch", "timeZone", "status", "active", "paused", "tables", "tradingDays", "revenue", "subtotal", "charges", "paidBills", "covers", "seatings", "bookings", "arrivals", "noShows", "cancelled", "noShowRate", "cancelRate", "turnover", "spendPerCover"].map((k) => [k, `L:${k}`]),
) as ExportLabels;

function data() {
  const raw = none();
  raw.tables = new Map([[1, 4]]);
  raw.revenue = [
    { branchId: 1, day: "2026-12-16", bills: 2, subtotalCents: 10_000, totalCents: 11_990 },
    { branchId: 1, day: "2026-12-17", bills: 1, subtotalCents: 5_000, totalCents: 5_995 },
  ];
  raw.sessions = [{ branchId: 1, day: "2026-12-16", sessions: 2, covers: 5, noParty: 0, settledCovers: 5, settledNoParty: 0 }];
  raw.bookings = [{ branchId: 1, day: "2026-12-16", bookings: 4, arrivals: 3, noShows: 1, cancelled: 0, bookedCovers: 8, arrivedCovers: 6, overdue: 0 }];
  return buildDashboard(range, [A, B], raw);
}

describe("exportRows / exportCsv", () => {
  test("daily by branch: one row per branch per day, zero-filled; amounts are plain decimals, counts are integers", () => {
    const rows = exportRows("daily", data(), labels);
    expect(rows[0]).toEqual(["L:day", "L:branch", "L:revenue", "L:subtotal", "L:charges", "L:paidBills", "L:covers", "L:seatings", "L:bookings"]);
    expect(rows.slice(1)).toEqual([
      ["2026-12-16", "Orchard", 119.9, 100, 19.9, 2, 5, 2, 4],
      ["2026-12-17", "Orchard", 59.95, 50, 9.95, 1, 0, 0, 0],
      ["2026-12-16", "=SUM(1+1)", 0, 0, 0, 0, 0, 0, 0],
      ["2026-12-17", "=SUM(1+1)", 0, 0, 0, 0, 0, 0, 0],
    ]);
  });

  test("branch summary: rates are percentages, undecidable ones are blank (never 0 or NaN), paused status uses the label", () => {
    const rows = exportRows("branches", data(), labels);
    expect(rows[1]).toEqual(["Orchard", "Asia/Singapore", "L:active", 4, 1, 179.85, 150, 29.85, 3, 5, 2, 4, 3, 1, 0, 25, 0, 0.5, 35.97]);
    expect(rows[2]).toEqual(["=SUM(1+1)", "Asia/Tokyo", "L:paused", 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, null, null, null, null]);
  });

  test("ledger: brand total per day, charges = total − subtotal", () => {
    const rows = exportRows("ledger", data(), labels);
    expect(rows).toEqual([
      ["L:day", "L:paidBills", "L:subtotal", "L:charges", "L:revenue"],
      ["2026-12-16", 2, 100, 19.9, 119.9],
      ["2026-12-17", 1, 50, 9.95, 59.95],
    ]);
  });

  test("csv text: BOM, CRLF, a branch name that looks like a formula is neutralised, Chinese headers survive", () => {
    const zh = { ...labels, day: "日期", branch: "门店" };
    const csv = exportCsv("daily", data(), zh);
    expect(csv.startsWith(`${BOM}日期,门店,`)).toBe(true);
    expect(csv).toContain("\r\n2026-12-16,'=SUM(1+1),0,");
    expect(csv).not.toMatch(/(^|,|\n)=SUM/);
    expect(csv.endsWith("\r\n")).toBe(true);
  });

  test("a brand with no activity still exports headers and zero rows (no crash on empty data)", () => {
    const empty = buildDashboard(range, [A], none());
    expect(exportRows("ledger", empty, labels)).toHaveLength(3);
    expect(exportRows("branches", empty, labels)[1]!.slice(-4)).toEqual([null, null, null, null]);
  });

  test("no guest data can leak: the sheets only contain headers, branch names, dates and numbers", () => {
    const d = data();
    for (const kind of ["daily", "branches", "ledger"] as const)
      for (const row of exportRows(kind, d, labels)) for (const cell of row) expect(typeof cell === "number" || cell === null || !/\+65|@|Guest/i.test(cell)).toBe(true);
  });

  test("filename is ASCII and carries kind and range", () => {
    expect(exportFilename("daily", { from: "2026-12-01", to: "2026-12-07" })).toBe("panda-tably-daily_2026-12-01_2026-12-07.csv");
  });
});
