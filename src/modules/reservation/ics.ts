/*
 * 日历文件（iCalendar，RFC 5545）。时间一律写 UTC（…Z），客人的日历按自己的时区换算，不会差时区。
 */

export type IcsEvent = {
  uid: string;
  /** 同一个 uid 改过几次：日历据此用新时间盖掉旧的。 */
  sequence: number;
  start: Date;
  end: Date;
  now: Date;
  summary: string;
  location: string;
  description: string;
  url?: string;
};

const utc = (d: Date) => d.toISOString().replace(/[-:]|\.\d{3}/g, "");

/** TEXT 值转义：反斜杠、分号、逗号、换行；其余控制字符去掉（名字、备注是客人填的）。 */
const text = (s: string) =>
  s
    .replace(/[\\;,]/g, "\\$&")
    .replace(/\r\n|\r|\n/g, "\\n")
    .replace(/[\u0000-\u001f\u007f]/g, " ");

/** 每行最多 75 个字节，续行以一个空格开头；按字符切，不会把一个汉字切成两半。 */
function fold(line: string): string {
  const encoder = new TextEncoder();
  let out = "";
  let size = 0;
  for (const ch of line) {
    const n = encoder.encode(ch).length;
    if (size + n > 75) {
      out += "\r\n ";
      size = 1;
    }
    out += ch;
    size += n;
  }
  return out;
}

export function buildIcs(e: IcsEvent): string {
  return (
    [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//Panda Tably//Booking//EN",
      "BEGIN:VEVENT",
      `UID:${e.uid}`,
      `SEQUENCE:${e.sequence}`,
      `DTSTAMP:${utc(e.now)}`,
      `DTSTART:${utc(e.start)}`,
      `DTEND:${utc(e.end)}`,
      `SUMMARY:${text(e.summary)}`,
      `LOCATION:${text(e.location)}`,
      `DESCRIPTION:${text(e.description)}`,
      ...(e.url ? [`URL:${e.url}`] : []),
      "END:VEVENT",
      "END:VCALENDAR",
    ]
      .map(fold)
      .join("\r\n") + "\r\n"
  );
}
