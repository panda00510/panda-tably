"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import { Link } from "@/i18n/navigation";

/** 改营业时间 / 特殊日期 / 停业后，营业时间里放不下的已确认预订（D40）。date 是它现在所属的营业日。 */
export type AffectedBooking = { id: number; date: string; startAt: Date; guestName: string; partySize: number };
/** count 是总数，items 只带界面要列出来的前几条；ids 是全部受影响的预订，确认保存时原样带回。 */
export type AffectedBookings = { branchId: number; timeZone: string; count: number; ids: number[]; items: AffectedBooking[] };

/** 保存前的就地确认：列出受影响的预订，让人选返回修改还是仍然保存。预订不会被自动取消。 */
export function AffectedBookingsNotice({
  affected,
  pending,
  backLabel,
  confirmLabel,
  onBack,
  onConfirm,
}: {
  affected: AffectedBookings;
  pending: boolean;
  backLabel?: string;
  confirmLabel?: string;
  onBack: () => void;
  onConfirm: () => void;
}) {
  const t = useTranslations("AffectedBookings");
  const format = useFormatter();
  const ref = useRef<HTMLDivElement>(null);
  const more = affected.count - affected.items.length;

  // 点保存的地方可能离这里很远（吸底的保存栏）：名单出来就带到眼前。名单变多再问一次时也一样。
  // 对齐底边、下面留出保存栏的高度：名单再长，两个按钮也看得见。
  useEffect(() => {
    ref.current?.focus({ preventScroll: true });
    ref.current?.scrollIntoView({ block: "end" });
  }, [affected]);

  return (
    <div ref={ref} role="alert" tabIndex={-1} className="scroll-mb-36 space-y-3 rounded-lg border border-status-dining/40 bg-status-dining-soft p-4 outline-none">
      <div className="space-y-1">
        <p className="text-sm font-medium text-status-dining-foreground">{t("title", { count: affected.count })}</p>
        <p className="text-sm">{t("body")}</p>
      </div>
      <ul className="divide-y rounded-lg border bg-background">
        {affected.items.map((b) => (
          <li key={b.id}>
            {/* 开新标签页：这边没保存的改动和名单都还在。 */}
            <Link
              href={`/branch/${affected.branchId}/reservations?date=${b.date}`}
              target="_blank"
              className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-0.5 px-3 py-2 text-sm hover:bg-muted"
            >
              <span className="tabular-nums">
                {format.dateTime(new Date(b.startAt), { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: affected.timeZone })}
              </span>
              <span className="min-w-0 font-medium wrap-anywhere">{b.guestName}</span>
              <span className="text-muted-foreground">{t("party", { count: b.partySize })}</span>
              <span className="ml-auto text-muted-foreground underline underline-offset-4">{t("view")}</span>
            </Link>
          </li>
        ))}
      </ul>
      {more > 0 && <p className="text-sm text-muted-foreground">{t("more", { count: more })}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="outline" className="h-11" disabled={pending} onClick={onBack}>
          {backLabel ?? t("back")}
        </Button>
        <Button variant="destructive" className="h-11" disabled={pending} onClick={onConfirm}>
          {confirmLabel ?? t("confirm")}
        </Button>
      </div>
    </div>
  );
}
