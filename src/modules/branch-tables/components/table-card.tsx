import { CalendarClock, Clock, GlassWater, StickyNote, TriangleAlert, Users } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { formatDuration } from "@/lib/duration";
import { isUrgent, tableAttention, type Attention } from "../attention";
import type { FloorTable, TableState } from "../board";

// 类名必须写成完整字面量，Tailwind 才能扫描到。样例和配色说明见 /dev/tokens。
export const statusClass: Record<TableState, { badge: string; dot: string; bar: string; card: string }> = {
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

/** 「超时 45 分钟」这样的一句话：桌卡、平面图、顶部提示条和桌台面板共用。 */
export function useAttentionText() {
  const t = useTranslations("FloorBoard.attention");
  const td = useTranslations("Duration");
  return ({ kind, minutes, unserved }: Attention) => {
    if (kind === "bill" && unserved) return t("billUnserved", { count: unserved });
    if (kind === "booking") {
      if (minutes === 0) return t("bookingNow");
      return t(minutes < 0 ? "booking" : "bookingLate", { duration: formatDuration(td, Math.abs(minutes)) });
    }
    // 忘关的桌开了好几个小时，分钟数没有用，带上反而在桌卡里被截断。
    return t(kind, { duration: formatDuration(td, kind === "forgotten" ? minutes - (minutes % 60) : minutes) });
  };
}

/** 两档提醒的图标：等不得的是三角，其余是钟（要水是水杯）。颜色之外靠图形分得开。 */
export function AttentionIcon({ attention, className }: { attention: Attention; className?: string }) {
  const Icon = isUrgent(attention) ? TriangleAlert : attention.kind === "water" ? GlassWater : Clock;
  return <Icon aria-hidden className={cn("shrink-0", className)} />;
}

/**
 * 桌卡：固定高度，桌号、容量、两行信息、一个主操作。其余操作在桌台面板里，点卡片任意空白处打开。
 * 有需要处理的事时第三行换成提示；等不得的是红字加红框，其余是深色字、不加框。
 * now 是这份桌态快照的时间，不是浏览器现在的时间：服务端渲染和浏览器显示一致，不会出现水合错位。
 */
export function TableCard({
  table,
  now,
  action,
  onOpen,
  busy,
  className,
}: {
  table: FloorTable;
  now: number;
  /** 主操作按钮（只读场合不传）。 */
  action?: ReactNode;
  /** 打开桌台面板（只读场合不传）。 */
  onOpen?: () => void;
  busy?: boolean;
  className?: string;
}) {
  const t = useTranslations("FloorBoard");
  const ts = useTranslations("TableStatus");
  const td = useTranslations("Duration");
  const format = useFormatter();
  const attentionText = useAttentionText();
  const time = (ms: number) => format.dateTime(new Date(ms), "clock");
  const { session } = table;
  const [attention] = tableAttention(table, now);
  const urgent = attention !== undefined && isUrgent(attention);
  // 备注（D8）：已订的桌看下一个订座的，用餐中的桌看这桌客人入座时的预订的。全文在面板里。
  const note = table.state === "reserved" ? table.reservation?.note : table.state === "dining" ? table.seated?.note : null;

  let headline: string | null = null;
  let detail: string | null = null;
  let aside: string | null = null;
  if (table.state === "reserved") {
    headline = table.nextReservationAt === null ? null : time(table.nextReservationAt);
    detail = table.reservation ? t("reservedBy", { name: table.reservation.guestName, count: table.reservation.partySize }) : null;
  } else {
    if (table.state === "dining" && session) {
      headline = session.partySize === null ? null : t("partyShort", { count: session.partySize });
      detail = formatDuration(td, minutesSince(now, session.openedAt), true);
    }
    if (table.state === "cleaning" && session?.closedAt) detail = formatDuration(td, minutesSince(now, session.closedAt), true);
    // 只标 12 小时内的下一个订座：卡片上只有钟点，明天的 09:00 会被当成今天的。
    if (table.nextReservationAt !== null && table.nextReservationAt - now < 12 * 3_600_000) aside = time(table.nextReservationAt);
  }
  if (attention) {
    detail = attentionText(attention);
    aside = null;
  }

  return (
    <article
      id={`table-${table.id}`}
      aria-label={`${table.code}, ${ts(table.state)}`}
      aria-busy={busy || undefined}
      className={cn(
        "relative flex h-31 scroll-mt-24 flex-col rounded-2xl border p-2 shadow-xs transition-colors",
        statusClass[table.state].card,
        urgent && "border-destructive ring-1 ring-destructive",
        className,
      )}
    >
      {onOpen && (
        <button
          type="button"
          aria-label={t("details", { code: table.code })}
          onClick={onOpen}
          className="absolute inset-0 cursor-pointer rounded-2xl outline-none focus-visible:ring-3 focus-visible:ring-ring"
        />
      )}
      <div className="flex h-6 items-center justify-between gap-1">
        <span className="min-w-0 truncate text-lg leading-6 font-semibold tracking-tight tabular-nums">{table.code}</span>
        <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground tabular-nums">
          {note && <StickyNote role="img" aria-label={t("hasNote")} className="size-3.5 text-foreground" />}
          <Users aria-hidden className="size-3" />
          <span aria-hidden>{table.capacityMax}</span>
          <span className="sr-only">{t("seats", { count: table.capacityMax })}</span>
        </span>
      </div>
      <p className="flex h-4 items-center gap-1.5 text-xs leading-4 font-medium">
        <span aria-hidden className={cn("size-2 shrink-0 rounded-full", statusClass[table.state].dot)} />
        <span className="truncate">
          {ts(table.state)}
          {headline && ` · ${headline}`}
        </span>
      </p>
      <p className={cn("flex h-4 items-center gap-1 text-xs leading-4 tabular-nums", urgent ? "font-semibold text-destructive" : attention ? "font-medium text-foreground" : "text-muted-foreground")}>
        {attention && <AttentionIcon attention={attention} className="size-3" />}
        <span className="truncate">{detail}</span>
        {aside && (
          <span className={cn("flex shrink-0 items-center gap-0.5", detail && "ml-auto")}>
            <CalendarClock aria-hidden className="size-3" />
            <span className="sr-only">{t("detailsNext")}</span>
            {aside}
          </span>
        )}
      </p>
      {/* 按钮要盖在「打开面板」那层上面 */}
      {action && <div className="relative mt-auto">{action}</div>}
    </article>
  );
}
