import { expect, test } from "vitest";
import { buildIcs } from "./ics";

const event = {
  uid: "abc@panda-tably",
  sequence: 2,
  start: new Date("2026-12-18T19:00:00+08:00"),
  end: new Date("2026-12-18T20:30:00+08:00"),
  now: new Date("2026-12-01T00:00:00.123Z"),
  summary: "订座：熊猫餐桌 牛车水店（2 位），靠窗；谢谢\\好",
  location: "Smith Street, Chinatown; Singapore",
  description: "Booking for Alex\r\nBEGIN:VEVENT\nsecond line",
  url: "https://example.test/book/r/abc",
};
const unfold = (s: string) => s.replace(/\r\n /g, "");

test("times are written in UTC, so any calendar shows the right local time", () => {
  const ics = buildIcs(event);
  expect(ics).toContain("\r\nDTSTART:20261218T110000Z\r\n");
  expect(ics).toContain("\r\nDTEND:20261218T123000Z\r\n");
  expect(ics).toContain("\r\nDTSTAMP:20261201T000000Z\r\n");
  expect(ics).toContain("\r\nSEQUENCE:2\r\n");
  expect(ics.startsWith("BEGIN:VCALENDAR\r\n")).toBe(true);
  expect(ics.endsWith("END:VCALENDAR\r\n")).toBe(true);
});

test("text is escaped so guest input cannot add fields or events", () => {
  const ics = unfold(buildIcs(event));
  expect(ics).toContain("SUMMARY:订座：熊猫餐桌 牛车水店（2 位），靠窗；谢谢\\\\好\r\n");
  expect(ics).toContain("LOCATION:Smith Street\\, Chinatown\\; Singapore\r\n");
  expect(ics).toContain("DESCRIPTION:Booking for Alex\\nBEGIN:VEVENT\\nsecond line\r\n");
  expect(ics.split("\r\n").filter((l) => l === "BEGIN:VEVENT")).toHaveLength(1);
  expect(ics).toContain("URL:https://example.test/book/r/abc\r\n");
  expect(buildIcs({ ...event, url: undefined })).not.toContain("URL:");
});

test("long lines are folded at 75 bytes without splitting a character", () => {
  const summary = "熊猫餐桌".repeat(30);
  const ics = buildIcs({ ...event, summary });
  for (const line of ics.split("\r\n")) expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
  expect(unfold(ics)).toContain(`SUMMARY:${summary}\r\n`);
  expect(ics).not.toContain("�");
});
