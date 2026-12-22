/** CSV 单元格：字符串、数字（原样输出，不做公式防护）、空值。 */
export type CsvCell = string | number | null;

/** Excel 会把 "UTF-8 BOM" 当作编码标记，没有它中文会乱码。 */
export const BOM = "\uFEFF";

/**
 * 公式注入防护（OWASP CSV injection）：字符串以 = + - @（含全角写法）开头，或以制表符 / 回车 / 换行开头（Excel 会跳过它们再判断）时，
 * 前面补一个单引号，表格软件就把它当文字。数字类型的单元格不经过这里，所以负数照常是 -12.34。
 * 以 + 开头的电话号码同样补引号：不补的话表格软件会把它当数字读，+ 号丢掉。
 */
export const guardFormula = (s: string) => (/^[=+\-@\t\r\n＝＋－＠]/.test(s) ? `'${s}` : s);

/** RFC 4180：含逗号、引号、换行的单元格加双引号，内部引号翻倍。 */
export function csvCell(cell: CsvCell): string {
  if (cell === null) return "";
  const text = typeof cell === "number" ? (Number.isFinite(cell) ? String(cell) : "") : guardFormula(cell);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** 整张表：BOM + CRLF 分行 + 末尾换行。 */
export const toCsv = (rows: CsvCell[][]) => BOM + rows.map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";

/** 分 → 金额数字（12.34）。用 number 而不是字符串，这样负数不会被公式防护加引号；输出不带货币符号和千分位。 */
export const money = (cents: number) => Math.round(cents) / 100;
