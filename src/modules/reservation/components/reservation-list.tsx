"use client";

import { ArrowRightLeft, Clock, MoreHorizontal, Pencil, Phone, StickyNote, UserCheck, UserX, X } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { Button, buttonVariants } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { isAnonymisedPhone } from "@/lib/anonymised";
import { formatDuration } from "@/lib/duration";
import { cn } from "@/lib/utils";
import { isOpen, type ReservationView } from "../manage-types";
import type { SheetState } from "./reservation-sheets";
import { StatusBadge } from "./status-badge";

/** 提前这么久算「快到了」（和可以提前入座的时间一样）。 */
const SOON_MS = 60 * 60_000;

const GROUPS = ["late", "soon", "later", "done"] as const;
type Group = (typeof GROUPS)[number];

/** 订了还没入座的按时间分三组，其余（已入座、完成、取消、未到店）归「已处理」。 */
function groupOf(r: ReservationView, now: number): Group {
  if (!isOpen(r)) return "done";
  if (now > r.startAt) return "late";
  return r.startAt - now <= SOON_MS ? "soon" : "later";
}

/** 姓名包含，或手机号以这几位数字结尾。 */
export function matchesBooking(r: Pick<ReservationView, "guestName" | "phone">, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  if (r.guestName.toLowerCase().includes(q)) return true;
  const digits = q.replace(/[\s-]/g, "");
  return /^\+?\d{2,}$/.test(digits) && !isAnonymisedPhone(r.phone) && r.phone.endsWith(digits.replace("+", ""));
}

export function ReservationList({
  rows,
  now,
  timeZone,
  busy,
  query,
  onSeat,
  onSheet,
}: {
  rows: ReservationView[];
  now: number;
  timeZone: string;
  busy: number[];
  /** 搜索框在看板的工具行里，这里只负责过滤。 */
  query: string;
  onSeat: (r: ReservationView) => void;
  onSheet: (s: SheetState) => void;
}) {
  const t = useTranslations("Reservations");
  const found = rows.filter((r) => matchesBooking(r, query));

  return (
    <div className="space-y-4">
      {found.length === 0 && (
        <p role="status" className="rounded-2xl border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">
          {t("search.none", { query: query.trim() })}
        </p>
      )}
      {GROUPS.map((group) => {
        const list = found.filter((r) => groupOf(r, now) === group);
        if (list.length === 0) return null;
        return (
          <section key={group} aria-labelledby={`bookings-${group}`} className="space-y-2">
            <h3 id={`bookings-${group}`} className={cn("flex items-baseline gap-2 text-sm font-semibold", group === "late" && "text-destructive")}>
              {t(`groups.${group}`)}
              <span className="text-xs font-normal text-muted-foreground tabular-nums">{list.length}</span>
            </h3>
            <ul className="space-y-2">
              {list.map((r) => (
                <Row key={r.id} r={r} group={group} now={now} timeZone={timeZone} busy={busy.includes(r.id)} onSeat={onSeat} onSheet={onSheet} />
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

function Row({
  r,
  group,
  now,
  timeZone,
  busy,
  onSeat,
  onSheet,
}: {
  r: ReservationView;
  group: Group;
  now: number;
  timeZone: string;
  busy: boolean;
  onSeat: (r: ReservationView) => void;
  onSheet: (s: SheetState) => void;
}) {
  const t = useTranslations("Reservations");
  const duration = useTranslations("Duration");
  const format = useFormatter();
  const time = (ms: number) => format.dateTime(new Date(ms), "time", { timeZone });
  const dim = r.status === "cancelled" || r.status === "no_show";
  const stripe =
    group === "late" ? "border-l-destructive" : r.status === "seated" ? "border-l-status-dining" : r.status === "confirmed" ? "border-l-status-reserved" : "border-l-border";
  // 不足一分钟不说「迟到 0 分钟」。
  const minutes = Math.floor(Math.abs(now - r.startAt) / 60_000);
  const relative = minutes < 1 ? null : group === "late" ? t("lateBy", { duration: formatDuration(duration, minutes) }) : group === "soon" ? t("dueIn", { duration: formatDuration(duration, minutes) }) : null;

  return (
    <li aria-busy={busy || undefined} className={cn("rounded-2xl border border-l-4 bg-card p-3 shadow-xs", stripe, busy && "opacity-70")}>
      <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
        <div className="min-w-24 shrink-0">
          <p className={cn("text-lg font-semibold tracking-tight whitespace-nowrap tabular-nums", dim && "text-muted-foreground line-through")}>{time(r.startAt)}</p>
          {relative ? (
            <p className={cn("text-xs font-medium whitespace-nowrap tabular-nums", group === "late" ? "text-destructive" : "text-muted-foreground")}>{relative}</p>
          ) : (
            <p className="text-xs whitespace-nowrap text-muted-foreground tabular-nums">{t("until", { time: time(r.endAt) })}</p>
          )}
        </div>
        <div className="min-w-0 flex-1 basis-44 space-y-1.5">
          <p className={cn("text-base font-semibold tracking-tight break-words", dim && "text-muted-foreground")}>{r.guestName}</p>
          <p className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-sm text-muted-foreground">
            <span className="rounded-md bg-muted px-2 py-0.5 text-xs font-medium text-foreground tabular-nums">{t("party", { count: r.partySize })}</span>
            <span className="rounded-md bg-muted px-2 py-0.5 text-xs font-medium text-foreground tabular-nums">{r.table ? t("tableCode", { code: r.table.code }) : t("noTable")}</span>
            <span className="tabular-nums">{isAnonymisedPhone(r.phone) ? "—" : r.phone}</span>
          </p>
          {r.note && (
            <p className="flex items-start gap-1.5 text-sm break-words">
              <StickyNote aria-hidden className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
              <span className="min-w-0 whitespace-pre-wrap">{r.note}</span>
            </p>
          )}
        </div>
        <StatusBadge r={r} now={now} />
      </div>

      {isOpen(r) && (
        <div className="mt-2.5 flex flex-wrap items-center gap-2 border-t pt-2.5">
          <BookingActions r={r} late={now > r.startAt} busy={busy} onSeat={onSeat} onSheet={onSheet} />
        </div>
      )}
    </li>
  );
}

/** 一条待入座预订能做的事。列表行和时间轴点开的面板共用：最常用的直接放出来，其余收进菜单。 */
export function BookingActions({
  r,
  late,
  busy,
  onSeat,
  onSheet,
}: {
  r: ReservationView;
  late: boolean;
  busy: boolean;
  onSeat: (r: ReservationView) => void;
  onSheet: (s: SheetState) => void;
}) {
  const t = useTranslations("Reservations");
  const move = [
    { key: "time", Icon: Clock, label: t("changeTime"), open: () => onSheet({ kind: "time", id: r.id }) },
    { key: "table", Icon: ArrowRightLeft, label: t("changeTable"), open: () => onSheet({ kind: "table", id: r.id }) },
  ];
  return (
    <>
      <Button type="button" className="h-11 px-3.5" disabled={busy} onClick={() => onSeat(r)}>
        <UserCheck aria-hidden />
        {t("seat")}
      </Button>
      {!isAnonymisedPhone(r.phone) && (
        <a href={`tel:${r.phone}`} aria-label={t("callName", { name: r.guestName })} className={cn(buttonVariants({ variant: "outline" }), "h-11 px-3.5")}>
          <Phone aria-hidden />
          {t("call")}
        </a>
      )}
      {late ? (
        <Button type="button" variant="outline" className="h-11 px-3.5" disabled={busy} onClick={() => onSheet({ kind: "noShow", id: r.id })}>
          <UserX aria-hidden />
          {t("noShow")}
        </Button>
      ) : (
        move.map(({ key, Icon, label, open }) => (
          <Button key={key} type="button" variant="outline" className="h-11 px-3.5" disabled={busy} onClick={open}>
            <Icon aria-hidden />
            {label}
          </Button>
        ))
      )}
      <DropdownMenu>
        <DropdownMenuTrigger disabled={busy} aria-label={t("more")} className={cn(buttonVariants({ variant: "ghost", size: "icon" }), "size-11")}>
          <MoreHorizontal aria-hidden />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-48">
          {late &&
            move.map(({ key, Icon, label, open }) => (
              <DropdownMenuItem key={key} className="h-11" onClick={open}>
                <Icon aria-hidden />
                {label}
              </DropdownMenuItem>
            ))}
          <DropdownMenuItem className="h-11" onClick={() => onSheet({ kind: "edit", id: r.id })}>
            <Pencil aria-hidden />
            {t("editDetails")}
          </DropdownMenuItem>
          <DropdownMenuItem variant="destructive" className="h-11" onClick={() => onSheet({ kind: "cancel", id: r.id })}>
            <X aria-hidden />
            {t("cancel")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}
