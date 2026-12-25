"use client";

import { CalendarPlus, Check, Info, MapPin, Navigation, Share2, StickyNote, X } from "lucide-react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { useState, useSyncExternalStore } from "react";
import { buttonVariants } from "@/components/ui/button";
import { Link } from "@/i18n/navigation";
import { cn } from "@/lib/utils";
import type { ReservationStatus } from "../schema";
import type { BookedReservation, BookingBranch, GuestActions } from "./booking-types";
import { GuestManage } from "./guest-actions";
import { callArgs } from "./slot-picker";

const noSubscribe = () => () => {};

/**
 * 订座确认页（/book/r/<编号>）：上面是「预订票」，下面是加日历 / 导航 / 分享，以及改时间 / 取消（D28）。
 * 日期时间按门店时区格式化；状态跟着预订走：门店或客人自己取消了就显示「已取消」，不再说「已订好」。
 */
export function BookingSuccess({
  code,
  branch,
  reservation,
  status,
  upcoming,
  changesLeft,
  today,
  maxDaysAhead,
  notifies,
  actions,
}: {
  code: string;
  branch: BookingBranch;
  reservation: BookedReservation;
  status: ReservationStatus;
  /** 还没到开始时间（服务端按请求时刻判断）。 */
  upcoming: boolean;
  changesLeft: number;
  today: string;
  maxDaysAhead: number | null;
  /** 哪类通知现在能真的发到客人手机上（D29）。 */
  notifies: { confirmed: boolean; rescheduled: boolean };
  actions: GuestActions;
}) {
  const t = useTranslations("Booking");
  const locale = useLocale();
  const format = useFormatter();
  const [copied, setCopied] = useState(false);
  // 用 http 打开局域网地址时浏览器既不给分享也不给剪贴板，按钮按了没反应，干脆不显示。
  const canShare = useSyncExternalStore(noSubscribe, () => typeof navigator.share === "function" || !!navigator.clipboard, () => false);
  const start = new Date(reservation.startAt);
  const tz = { timeZone: branch.timeZone };
  const confirmed = status === "confirmed";
  const inactive = status === "cancelled" || status === "no_show";
  const mapUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${branch.name} ${branch.address}`.trim())}`;

  const share = async () => {
    const url = window.location.href;
    try {
      if (navigator.share) return await navigator.share({ url });
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // 客人取消了分享，或剪贴板不可用
    }
  };

  const tile = "flex min-h-16 flex-1 flex-col items-center justify-center gap-1 rounded-2xl border bg-card px-2 py-2 text-center text-sm font-medium shadow-xs outline-none hover:border-primary/45 hover:bg-brand-soft focus-visible:ring-3 focus-visible:ring-ring/50";

  return (
    <div className="mx-auto max-w-md space-y-4 pb-8 animate-fade-up motion-reduce:animate-none">
      <div className="flex flex-col items-center gap-2 text-center">
        <span aria-hidden className={cn("flex size-14 items-center justify-center rounded-full shadow-md", inactive ? "bg-muted text-muted-foreground" : "bg-primary text-primary-foreground")}>
          {inactive ? <X strokeWidth={3} className="size-6" /> : <Check strokeWidth={3} className="size-7" />}
        </span>
        <h1 className="font-display text-2xl font-semibold tracking-tight">{t(`success.title.${status}`)}</h1>
        <p className="text-muted-foreground">{t(`success.lead.${status}`, { branch: branch.name })}</p>
      </div>

      <article aria-label={t("yourTable")} className={cn("overflow-hidden rounded-3xl border bg-card shadow-lg", inactive && "shadow-xs")}>
        <div className={cn("space-y-1 px-5 py-6 text-center", inactive ? "bg-muted text-foreground" : "bg-brand-banner text-primary-foreground")}>
          <p className={cn("text-5xl font-semibold tracking-tight tabular-nums", inactive && "line-through")}>{format.dateTime(start, { hour: "numeric", minute: "2-digit", ...tz })}</p>
          <p className="text-base font-semibold">{format.dateTime(start, { weekday: "long", day: "numeric", month: "long", ...tz })}</p>
          <p className={cn("text-sm", inactive ? "text-muted-foreground" : "opacity-90")}>
            {t("guestCount", { count: reservation.partySize })} · {t("success.forName", { name: reservation.guestName })}
          </p>
        </div>
        {reservation.note && (
          <p className="flex items-start gap-1.5 border-b border-dashed px-5 py-3 text-sm break-words whitespace-pre-wrap">
            <StickyNote aria-hidden className="mt-0.5 size-4 shrink-0 text-brand" />
            <span className="sr-only">{t("note")}</span>
            {reservation.note}
          </p>
        )}
        <div className="px-5 py-4">
          <p className="text-base font-semibold">{branch.name}</p>
          {branch.address && (
            <p className="mt-1 flex items-start gap-1.5 text-sm wrap-anywhere text-muted-foreground">
              <MapPin aria-hidden className="mt-0.5 size-4 shrink-0 text-brand" />
              {branch.address}
            </p>
          )}
        </div>
      </article>

      {confirmed && (
        <p className="flex items-start gap-2 rounded-2xl border bg-card/80 p-4 text-sm text-muted-foreground">
          <Info aria-hidden className="mt-0.5 size-4 shrink-0 text-brand" />
          <span>{t(notifies.confirmed ? "success.whatsapp" : "success.save")}</span>
        </p>
      )}

      {!inactive && status !== "completed" && (
        <div className="flex gap-2">
          {confirmed && upcoming && (
            // 普通链接而不是 Link：这是下载日历文件，不是页面跳转。
            <a href={`/api/book/r/${code}/calendar?lang=${locale}`} className={tile}>
              <CalendarPlus aria-hidden className="size-5 text-brand" />
              {t("success.calendar")}
            </a>
          )}
          <a href={mapUrl} target="_blank" rel="noopener noreferrer" className={tile}>
            <Navigation aria-hidden className="size-5 text-brand" />
            {t("success.map")}
          </a>
          {confirmed && canShare && (
            <button type="button" onClick={() => void share()} className={tile}>
              {copied ? <Check aria-hidden className="size-5 text-brand" /> : <Share2 aria-hidden className="size-5 text-brand" />}
              <span aria-live="polite">{copied ? t("copied") : t("success.share")}</span>
            </button>
          )}
        </div>
      )}

      {confirmed && upcoming && (
        <GuestManage
          code={code}
          branch={branch}
          startAt={reservation.startAt}
          partySize={reservation.partySize}
          changesLeft={changesLeft}
          today={today}
          maxDaysAhead={maxDaysAhead}
          notifies={notifies}
          actions={actions}
        />
      )}

      {branch.phone && !(confirmed && upcoming) && (
        <p className="text-center text-sm text-muted-foreground">{t.rich(confirmed ? "success.started" : "success.call", callArgs(branch.phone))}</p>
      )}

      {!confirmed && status !== "seated" && (
        <Link href={`/book/${branch.slug}`} className={cn(buttonVariants({ size: "lg" }), "h-12 w-full rounded-xl text-base")}>
          {t("success.again")}
        </Link>
      )}
      {confirmed && (
        <p className="text-center">
          <Link href={`/book/${branch.slug}`} className="inline-flex min-h-11 items-center px-2 text-sm font-medium text-primary underline-offset-4 hover:underline">
            {t("success.again")}
          </Link>
        </p>
      )}
    </div>
  );
}
