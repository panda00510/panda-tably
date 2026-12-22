"use client";

// 「我的订座」：这台设备订过座就在首页放一个回到确认页的入口。
// 本机只存公开编号（不存姓名、手机号）；时间和状态每次现查，结束 / 取消的顺手删掉。不做手机号查询（会泄露别人的订座）。
import { ChevronRight, Ticket } from "lucide-react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { localize } from "@/i18n/localized-text";
import { Link } from "@/i18n/navigation";
import type { MyBooking } from "./booking-types";

const KEY = "panda-tably:bookings";
const MAX = 5;

function read(): string[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((c): c is string => typeof c === "string").slice(0, MAX) : [];
  } catch {
    return []; // 隐私模式 / 被改坏了：当作没订过
  }
}

function write(codes: string[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(codes.slice(0, MAX)));
  } catch {
    // 存不了就不提供这个入口
  }
}

export const rememberBooking = (code: string) => write([code, ...read().filter((c) => c !== code)]);

/** load 返回 null = 查不了（限流）：保留记录，给一个不带时间的链接。 */
export function MyBookings({ load }: { load: (codes: string[]) => Promise<MyBooking[] | null> }) {
  const t = useTranslations("Booking.mine");
  const format = useFormatter();
  const locale = useLocale();
  const [state, setState] = useState<{ codes: string[]; found?: MyBooking[] | null }>({ codes: [] });

  useEffect(() => {
    let alive = true;
    void (async () => {
      const codes = read();
      if (codes.length === 0) return;
      setState({ codes });
      const found = await load(codes).catch(() => null);
      // 查的这一会儿里可能又订了一笔：只删这次问过、且已经结束的。
      if (found) write(read().filter((c) => !codes.includes(c) || found.some((b) => b.code === c)));
      if (alive) setState({ codes, found });
    })();
    return () => {
      alive = false;
    };
  }, [load]);

  const { codes, found } = state;
  if (codes.length === 0 || found?.length === 0) return null;
  if (found === undefined) return <Skeleton aria-busy className="h-16 w-full rounded-2xl" />;

  const items = found ?? codes.slice(0, 1).map((code) => ({ code, branchName: {}, startAt: "", timeZone: "" }));
  return (
    <section aria-label={t("title")} className="space-y-2">
      <h2 className="text-sm font-semibold">{t("title")}</h2>
      <ul className="space-y-2">
        {items.map((b) => (
          <li key={b.code}>
            <Link
              href={`/book/r/${b.code}`}
              className="flex min-h-16 items-center gap-3 rounded-2xl border border-primary/25 bg-brand-soft px-4 py-2.5 outline-none hover:border-primary/50 focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              <Ticket aria-hidden className="size-5 shrink-0 text-brand" />
              <span className="min-w-0 flex-1">
                <span className="block font-semibold tabular-nums">
                  {b.startAt ? format.dateTime(new Date(b.startAt), { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: b.timeZone }) : t("view")}
                </span>
                {b.startAt && <span className="block text-sm text-muted-foreground">{localize(b.branchName, locale)}</span>}
              </span>
              <ChevronRight aria-hidden className="size-4 shrink-0 text-brand" />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
