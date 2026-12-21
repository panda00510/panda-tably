// 金额一律整数「分」存储；这里只管后台输入框和「分」之间的转换。显示用 Intl 货币格式（next-intl 的 formatter）。

/** "6.8" / "6.80" / "6" → 680；空串或格式不对返回 null。最多两位小数，不收负数和千分位。 */
export function parsePriceInput(input: string): number | null {
  const s = input.trim();
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(s)) return null;
  const [whole, frac = ""] = s.split(".");
  return Number(whole) * 100 + Number(frac.padEnd(2, "0"));
}

/** 680 → "6.80"，回填到输入框。 */
export const centsToInput = (cents: number) => (cents / 100).toFixed(2);

export const CURRENCY = "SGD";
