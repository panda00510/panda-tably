/**
 * 手机号归一成 E.164（+6591234567），不合法返回 null。WhatsApp 要的就是这个格式，也让「同一个号」的各种写法算同一个号。
 * 假设（门店在新加坡）：没写国家码的 8 位号码（3/6/8/9 开头）按 +65 处理；以 65 开头的 10 位也补上 +；
 * 其他号码必须带 + 或 00 国家码。
 */
export function normalizePhone(raw: string): string | null {
  let s = raw.trim().replace(/[\s\-().]/g, "");
  if (s.startsWith("00")) s = `+${s.slice(2)}`;
  else if (/^[3689]\d{7}$/.test(s)) s = `+65${s}`;
  else if (/^65[3689]\d{7}$/.test(s)) s = `+${s}`;
  return /^\+[1-9]\d{7,14}$/.test(s) ? s : null;
}
