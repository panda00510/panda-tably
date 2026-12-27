"use client";

import { useFormatter, useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { localize } from "@/i18n/localized-text";
import type { Locale } from "@/i18n/routing";
import { formatDuration } from "@/lib/duration";
import { cn } from "@/lib/utils";
import type { Floor, FloorTable, UnservedBatch } from "../board";

/* 面板里的三个确认 / 选择：预订入座、换桌、关台。 */

export function SeatConfirm({ table, onConfirm, onWalkIn, onCancel }: { table: FloorTable; onConfirm: () => void; onWalkIn: () => void; onCancel: () => void }) {
  const t = useTranslations("FloorBoard");
  const format = useFormatter();
  const r = table.reservation;
  return (
    <>
      <SheetHeader className="pr-14">
        <SheetTitle>{t("seatTitle", { code: table.code })}</SheetTitle>
        <SheetDescription>{t("seatBody")}</SheetDescription>
      </SheetHeader>
      <div className="flex-1 space-y-3 overflow-y-auto px-4">
        {r && (
          <dl className="space-y-2 rounded-lg border bg-muted/40 p-3 text-sm">
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">{t("seatGuest")}</dt>
              <dd className="min-w-0 text-right font-medium break-words">{r.guestName}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">{t("seatParty")}</dt>
              <dd className="font-medium tabular-nums">{r.partySize}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">{t("seatTime")}</dt>
              <dd className="font-medium tabular-nums">{format.dateTime(new Date(r.startAt), "clock")}</dd>
            </div>
            {r.note && (
              <div className="space-y-1 border-t pt-2">
                <dt className="text-muted-foreground">{t("seatNote")}</dt>
                <dd className="font-medium break-words whitespace-pre-wrap">{r.note}</dd>
              </div>
            )}
          </dl>
        )}
      </div>
      <SheetFooter>
        <Button type="button" className="h-11" onClick={onConfirm}>
          {t("seatAction")}
        </Button>
        <Button type="button" variant="outline" className="h-11" onClick={onWalkIn}>
          {t("seatWalkIn")}
        </Button>
        <Button type="button" variant="ghost" className="h-11" onClick={onCancel}>
          {t("cancel")}
        </Button>
      </SheetFooter>
    </>
  );
}

export function MovePicker({ table, floor, onPick }: { table: FloorTable; floor: Floor; onPick: (toTableId: number) => void }) {
  const t = useTranslations("FloorBoard");
  const locale = useLocale() as Locale;
  const party = table.session?.partySize ?? null;
  const areaName = new Map(floor.areas.map((a) => [a.id, localize(a.name, locale)]));
  // 坐得下的排前面，同样坐得下的优先小桌（别把大桌浪费给两个人）。
  const fits = (x: FloorTable) => party === null || x.capacityMax >= party;
  const candidates = floor.tables
    .filter((x) => x.state === "free" && x.id !== table.id)
    .sort((a, b) => Number(!fits(a)) - Number(!fits(b)) || a.capacityMax - b.capacityMax || a.code.localeCompare(b.code, "en", { numeric: true }));

  return (
    <>
      <SheetHeader className="pr-14">
        <SheetTitle>{t("moveTitle", { code: table.code })}</SheetTitle>
        <SheetDescription>{t("moveBody")}</SheetDescription>
      </SheetHeader>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">
        {candidates.length === 0 ? (
          <p className="rounded-2xl border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">{t("moveNone")}</p>
        ) : (
          <ul className="grid grid-cols-2 gap-2">
            {candidates.map((x) => (
              <li key={x.id}>
                <button
                  type="button"
                  onClick={() => {
                    if (!fits(x)) toast.warning(t("overSeats", { code: x.code, count: x.capacityMax, party: party! }), { duration: 10_000 });
                    onPick(x.id);
                  }}
                  className={cn(
                    "flex min-h-16 w-full flex-col items-start justify-center gap-0.5 rounded-lg border bg-card px-3 py-2 text-left outline-none transition-colors hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50",
                    !fits(x) && "text-muted-foreground",
                  )}
                >
                  <span className="text-base font-semibold tabular-nums">{x.code}</span>
                  <span className="max-w-full truncate text-xs text-muted-foreground">
                    {t("seats", { count: x.capacityMax })} · {areaName.get(x.areaId)}
                  </span>
                  {!fits(x) && <span className="text-xs font-medium">{t("tooSmall")}</span>}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  );
}

export function CloseConfirm({
  table,
  now,
  unpaid,
  unserved,
  canForce,
  onConfirm,
  onForce,
  onConfirmUnserved,
  onBill,
  onCancel,
}: {
  table: FloorTable;
  now: number;
  unpaid: boolean;
  unserved?: UnservedBatch[];
  canForce: boolean;
  onConfirm: () => void;
  onForce: () => void;
  onConfirmUnserved: () => void;
  onBill: () => void;
  onCancel: () => void;
}) {
  const t = useTranslations("FloorBoard");
  const locale = useLocale() as Locale;
  const format = useFormatter();
  const td = useTranslations("Duration");
  const duration = formatDuration(td, table.session ? (now - table.session.openedAt) / 60_000 : 0);
  // 服务端说「有未付款的单」：主操作改成去结账；经理另有「不收款关台」。
  // 厨房还有没出的单（D16）：列出来，确认后才关台。
  if (unserved && unserved.length > 0)
    return (
      <>
        <SheetHeader className="pr-14">
          <SheetTitle>{t("unservedTitle", { code: table.code, count: unserved.length })}</SheetTitle>
          <SheetDescription>{t("unservedBody")}</SheetDescription>
        </SheetHeader>
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4">
          <ul className="space-y-2">
            {unserved.map((b) => (
              <li key={b.id} className="rounded-lg border bg-muted/40 p-3 text-sm">
                <p className="mb-1.5 flex justify-between gap-3 text-xs font-medium text-muted-foreground">
                  <span>{t("unservedRound", { seq: b.seq })}</span>
                  <span className="tabular-nums">{format.dateTime(new Date(b.createdAt), "clock")}</span>
                </p>
                <ul className="space-y-0.5">
                  {b.lines.map((l, i) => (
                    <li key={i} className="flex gap-2">
                      <span className="w-8 shrink-0 text-right font-medium tabular-nums">{l.quantity}×</span>
                      <span className="min-w-0 break-words">{localize(l.name, locale)}</span>
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        </div>
        <SheetFooter>
          <Button type="button" variant="outline" className="h-11 text-destructive" onClick={onConfirmUnserved}>
            {t("unservedConfirm")}
          </Button>
          <Button type="button" className="h-11" onClick={onCancel}>
            {t("keepOpen")}
          </Button>
        </SheetFooter>
      </>
    );
  if (unpaid)
    return (
      <>
        <SheetHeader className="pr-14">
          <SheetTitle>{t("unpaidTitle", { code: table.code })}</SheetTitle>
          <SheetDescription>{canForce ? t("unpaidBodyManager") : t("unpaidBody")}</SheetDescription>
        </SheetHeader>
        <SheetFooter>
          <Button type="button" className="h-11" onClick={onBill}>
            {t("bill")}
          </Button>
          {canForce && (
            <Button type="button" variant="outline" className="h-11 text-destructive" onClick={onForce}>
              {t("closeUnpaidAction")}
            </Button>
          )}
          <Button type="button" variant="ghost" className="h-11" onClick={onCancel}>
            {t("keepOpen")}
          </Button>
        </SheetFooter>
      </>
    );
  return (
    <>
      <SheetHeader className="pr-14">
        <SheetTitle>{t("closeTitle", { code: table.code })}</SheetTitle>
        <SheetDescription>{t("closeBody", { duration })}</SheetDescription>
      </SheetHeader>
      <SheetFooter>
        <Button type="button" className="h-11" onClick={onConfirm}>
          {t("closeAction")}
        </Button>
        <Button type="button" variant="ghost" className="h-11" onClick={onCancel}>
          {t("keepOpen")}
        </Button>
      </SheetFooter>
    </>
  );
}
