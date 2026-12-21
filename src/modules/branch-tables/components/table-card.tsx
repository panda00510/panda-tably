import { StickyNote, Users } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { overtimeMinutes, type FloorTable, type TableState } from "../board";

// 类名必须写成完整字面量，Tailwind 才能扫描到。样例和配色说明见 /dev/tokens。
const statusClass: Record<TableState, { badge: string; dot: string; bar: string; card: string }> = {
  free: {
    badge: "bg-status-free-soft text-status-free-foreground ring-1 ring-border",
    dot: "bg-status-free",
    bar: "bg-border/70",
    card: "bg-card border-border hover:border-foreground/20",
  },
  reserved: {
    badge: "bg-status-reserved-soft text-status-reserved-foreground",
    dot: "bg-status-reserved",
    bar: "bg-status-reserved",
    card: "bg-status-reserved-soft/85 border-status-reserved/40 hover:border-status-reserved/70",
  },
  dining: {
    badge: "bg-status-dining-soft text-status-dining-foreground",
    dot: "bg-status-dining",
    bar: "bg-status-dining",
    card: "bg-status-dining-soft/85 border-status-dining/50 hover:border-status-dining/80",
  },
  cleaning: {
    badge: "bg-status-cleaning-soft text-status-cleaning-foreground",
    dot: "bg-status-cleaning",
    bar: "bg-status-cleaning",
    card: "bg-status-cleaning-soft/85 border-status-cleaning/40 hover:border-status-cleaning/70",
  },
};

/** 桌态徽章：圆点 + 文字（状态永远配文字，不单靠颜色）。 */
export function TableStatusBadge({ status, className }: { status: TableState; className?: string }) {
  const t = useTranslations("TableStatus");
  return (
    <span className={cn("inline-flex h-6 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium", statusClass[status].badge, className)}>
      <span className="relative flex size-1.5">
        {status === "dining" && (
          <span aria-hidden className={cn("absolute inline-flex size-full animate-ping rounded-full opacity-70 motion-reduce:animate-none", statusClass[status].dot)} />
        )}
        <span aria-hidden className={cn("relative inline-flex size-1.5 rounded-full", statusClass[status].dot)} />
      </span>
      {t(status)}
    </span>
  );
}

/** 筛选芯片上用的小圆点，和徽章同色。 */
export function StatusDot({ status, className }: { status: TableState; className?: string }) {
  return <span aria-hidden className={cn("size-2 rounded-full", statusClass[status].dot, className)} />;
}

const minutesSince = (now: number, at: number) => Math.max(0, Math.floor((now - at) / 60_000));

/**
 * 桌卡：桌号、容量、桌态徽章、一两行补充信息。操作按钮由上层通过 actions 传入（只读场合不传）。
 * now 是这份桌态快照的时间，不是浏览器现在的时间：服务端渲染和浏览器显示一致，不会出现水合错位。
 */
export function TableCard({
  table,
  now,
  actions,
  busy,
  className,
}: {
  table: FloorTable;
  now: number;
  actions?: ReactNode;
  busy?: boolean;
  className?: string;
}) {
  const t = useTranslations("FloorBoard");
  const ts = useTranslations("TableStatus");
  const format = useFormatter();
  const time = (ms: number) => format.dateTime(new Date(ms), "time");
  const { session } = table;
  const overtime = overtimeMinutes(table, now);
  // 用餐进度比例（0–100%）：有预计结束时间时，在卡片上展示一条直观的用餐时长进度条。
  const diningProgress =
    table.state === "dining" && session?.expectedEndAt != null && session.expectedEndAt > session.openedAt
      ? Math.min(100, Math.max(4, Math.round(((now - session.openedAt) / (session.expectedEndAt - session.openedAt)) * 100)))
      : null;
  // 备注（D8）：已订的桌看下一个订座的，用餐中的桌看这桌客人入座时的预订的。
  const note = table.state === "reserved" ? table.reservation?.note : table.state === "dining" ? table.seated?.note : null;

  // 第一行：当前这桌的情况；第二行：之后的订座提示（用餐中、待清台、空桌时提醒几点有人来）。
  let primary: string | null = null;
  if (table.state === "reserved" && table.nextReservationAt !== null) primary = t("reservedAt", { time: time(table.nextReservationAt) });
  if (table.state === "dining" && session) {
    const minutes = minutesSince(now, session.openedAt);
    primary = session.partySize === null ? t("diningFor", { minutes }) : t("diningParty", { count: session.partySize, minutes });
  }
  if (table.state === "cleaning" && session?.closedAt) primary = t("cleaningSince", { minutes: minutesSince(now, session.closedAt) });
  const secondary =
    table.state === "reserved"
      ? table.reservation && t("reservedBy", { name: table.reservation.guestName, count: table.reservation.partySize })
      : table.nextReservationAt !== null
        ? t("nextBooking", { time: time(table.nextReservationAt) })
        : null;

  return (
    <article
      aria-label={`${table.code}, ${ts(table.state)}`}
      aria-busy={busy || undefined}
      className={cn(
        "relative flex min-h-36 flex-col justify-between gap-3 overflow-hidden rounded-2xl border p-3.5 pt-4 shadow-xs transition-all duration-200 hover:-translate-y-0.5 hover:shadow-md motion-reduce:transition-none motion-reduce:hover:translate-y-0",
        statusClass[table.state].card,
        className,
      )}
    >
      <span aria-hidden className={cn("absolute inset-x-0 top-0 h-1.5 transition-colors", statusClass[table.state].bar)} />
      <div className="flex items-center justify-between gap-2">
        <span className="min-w-0 truncate text-xl font-semibold tracking-tight tabular-nums">{table.code}</span>
        <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-background/85 px-2 py-0.5 text-xs font-medium text-muted-foreground ring-1 ring-border/70">
          <Users aria-hidden className="size-3" />
          {t("seats", { count: table.capacityMax })}
        </span>
      </div>
      <div className="space-y-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <TableStatusBadge status={table.state} />
          {overtime !== null && (
            <span className="inline-flex h-6 items-center rounded-full bg-destructive/10 px-2.5 text-xs font-medium text-destructive tabular-nums">{t("overtime", { minutes: overtime })}</span>
          )}
        </div>
        {/* 信息区固定两行高，没有内容也占位，保证各卡片的徽章和按钮对齐。 */}
        <div className="h-8 text-xs leading-4 text-muted-foreground tabular-nums">
          <p title={primary ?? undefined} className="truncate">{primary}</p>
          <p title={secondary ?? undefined} className="truncate">{secondary}</p>
        </div>
        {diningProgress !== null && (
          <div aria-hidden className="h-1.5 w-full overflow-hidden rounded-full bg-background/80">
            <div
              className={cn("h-full rounded-full transition-all duration-300", overtime !== null ? "bg-destructive" : "bg-status-dining")}
              style={{ width: `${diningProgress}%` }}
            />
          </div>
        )}
        {note && (
          <p title={note} className="flex items-start gap-1 text-xs leading-4 text-foreground">
            <StickyNote aria-hidden className="mt-px size-3 shrink-0 text-muted-foreground" />
            <span className="line-clamp-2 break-words">{note}</span>
          </p>
        )}
      </div>
      {actions}
    </article>
  );
}
