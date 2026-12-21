/**
 * 门店本地时间 ⇄ UTC 瞬间。只用 Intl，不引日期库。
 * 约定：日期是 "YYYY-MM-DD"（门店本地日历日），一天内的时刻用「当天 0 点起的分钟数」表示，
 * 可以 ≥ 1440，表示次日（营业到凌晨 2 点 = 1560）。
 */

const partsFormatter = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string) {
  let f = partsFormatter.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      weekday: "short",
    });
    partsFormatter.set(timeZone, f);
  }
  return f;
}

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** 某个瞬间在门店时区里是哪天、星期几（ISO：1=周一 … 7=周日）、几点几分。 */
export function zonedParts(instant: Date, timeZone: string) {
  const p = Object.fromEntries(formatterFor(timeZone).formatToParts(instant).map((x) => [x.type, x.value]));
  return {
    date: `${p.year}-${p.month}-${p.day}`,
    isoWeekday: WEEKDAYS.indexOf(p.weekday!) + 1,
    minutes: Number(p.hour) * 60 + Number(p.minute),
    seconds: Number(p.second),
  };
}

/** 该时区在这个瞬间比 UTC 快多少毫秒。 */
function offsetMs(instant: Date, timeZone: string) {
  const { date, minutes, seconds } = zonedParts(instant, timeZone);
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const asUtc = Date.UTC(y, m - 1, d, 0, minutes, seconds);
  return asUtc - Math.floor(instant.getTime() / 1000) * 1000;
}

/** 门店本地「date 当天 0 点 + minutes 分钟」对应的 UTC 瞬间。 */
export function zonedToUtc(date: string, minutes: number, timeZone: string): Date {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const guess = Date.UTC(y, m - 1, d, 0, minutes);
  // 两次校正：第一次用「猜测瞬间」的偏移，若跨过夏令时切换点，再用校正后瞬间的偏移重算。
  // ponytail: 夏令时「跳过的那一小时」里的本地时间不存在，这里会落到切换后的时刻；新加坡无夏令时，有海外门店再细化。
  const first = guess - offsetMs(new Date(guess), timeZone);
  const second = guess - offsetMs(new Date(first), timeZone);
  return new Date(second);
}

/** ISO 星期几（1=周一 … 7=周日），按日历日计算，与时区无关。 */
export function isoWeekdayOf(date: string): number {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const js = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0=周日
  return js === 0 ? 7 : js;
}

/** "HH:MM" 或 Postgres time 的 "HH:MM:SS" → 分钟数。 */
export function timeToMinutes(time: string): number {
  const [h, m] = time.split(":").map(Number) as [number, number];
  return h * 60 + m;
}

/** 日历日加减天数（"YYYY-MM-DD" → "YYYY-MM-DD"），与时区无关。 */
export function addDays(date: string, n: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}
