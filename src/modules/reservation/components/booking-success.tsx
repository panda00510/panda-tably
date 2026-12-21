"use client";

import { Check, Copy, MapPin, MessageCircle, StickyNote, X } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useState } from "react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Link } from "@/i18n/navigation";
import { cn } from "@/lib/utils";
import type { ReservationStatus } from "../schema";
import type { BookedReservation, BookingBranch } from "./booking-types";

/**
 * 订座确认页的「预订票」（/book/r/<编号>）：大号时间 + 日期 + 人数 + 备注，下面一条带缺口的虚线，再是门店和联系方式。
 * 日期时间按门店时区格式化（不是浏览器所在时区），语种跟当前界面一致。刷新、以后从 WhatsApp 链接点进来都是这一页；
 * 状态跟着预订走：门店取消了就显示「已取消」，不再说「已订好」。
 */
export function BookingSuccess({
  branch,
  reservation,
  status = "confirmed",
}: {
  branch: BookingBranch;
  reservation: BookedReservation;
  status?: ReservationStatus;
}) {
  const t = useTranslations("Booking");
  const format = useFormatter();
  const [copied, setCopied] = useState(false);
  const start = new Date(reservation.startAt);
  const tz = { timeZone: branch.timeZone };
  const tel = branch.phone?.replace(/\s/g, "");
  const inactive = status === "cancelled" || status === "no_show";

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // 剪贴板不可用时静默忽略
    }
  };

  return (
    <div className="mx-auto max-w-md space-y-6 pb-8 animate-fade-up">
      <div className="flex flex-col items-center gap-3 pt-2 text-center">
        <div className="relative">
          {!inactive && (
            <span
              aria-hidden
              className="absolute inset-0 rounded-full bg-primary/20 animate-ping motion-reduce:animate-none"
              style={{ animationIterationCount: 2, animationDuration: "1.4s" }}
            />
          )}
          <span
            className={cn(
              "relative flex size-16 items-center justify-center rounded-full shadow-md animate-in zoom-in-50 fade-in duration-500 motion-reduce:animate-none",
              inactive ? "bg-muted text-muted-foreground" : "bg-primary text-primary-foreground",
            )}
          >
            {inactive ? (
              <X aria-hidden strokeWidth={3} className="size-7" />
            ) : (
              <Check aria-hidden strokeWidth={3} className="size-8 animate-in delay-200 duration-500 fade-in motion-reduce:animate-none" />
            )}
          </span>
        </div>
        <h1 className="text-2xl font-semibold tracking-tight">{t(`success.title.${status}`)}</h1>
        <p className="text-muted-foreground">{t(`success.lead.${status}`, { branch: branch.name })}</p>
      </div>

      {/* 电子餐券票面：深班兰品牌顶部 + 左右半圆撕口 */}
      <article aria-label={t("yourTable")} className={cn("relative overflow-hidden rounded-3xl border bg-card shadow-lg", inactive && "opacity-75")}>
        <div className={cn("relative space-y-1.5 px-6 py-8 text-center", inactive ? "bg-muted text-foreground" : "bg-brand-banner text-primary-foreground")}>
          {!inactive && <div aria-hidden className="pointer-events-none absolute inset-0 bg-dot-grid-inverse opacity-45" />}
          <p className={cn("relative font-display text-5xl font-semibold tracking-tight tabular-nums sm:text-6xl", inactive && "line-through")}>
            {format.dateTime(start, { hour: "numeric", minute: "2-digit", ...tz })}
          </p>
          <p className="relative text-base font-semibold">{format.dateTime(start, { weekday: "long", day: "numeric", month: "long", ...tz })}</p>
          <p className={cn("relative text-sm", inactive ? "text-muted-foreground" : "opacity-90")}>
            {t("guestCount", { count: reservation.partySize })} · {t("success.forName", { name: reservation.guestName })}
          </p>
        </div>

        {/* 票券撕口虚线 */}
        <div aria-hidden className="relative flex items-center bg-card">
          <span className="-ml-3 size-6 rounded-full border bg-background" />
          <div className="flex-1 border-t border-dashed border-border" />
          <span className="-mr-3 size-6 rounded-full border bg-background" />
        </div>

        {reservation.note && (
          <div className="border-b border-dashed px-6 py-4">
            <h2 className="text-xs font-medium text-muted-foreground">{t("note")}</h2>
            <p className="mt-1 flex items-start gap-1.5 text-sm break-words whitespace-pre-wrap">
              <StickyNote aria-hidden className="mt-0.5 size-4 shrink-0 text-brand" />
              {reservation.note}
            </p>
          </div>
        )}
        <div className="px-6 py-5">
          <h2 className="text-xs font-medium text-muted-foreground">{t("success.where")}</h2>
          <p className="mt-1 text-base font-semibold">{branch.name}</p>
          {branch.address && (
            <p className="mt-1 flex items-start gap-1.5 text-sm text-muted-foreground">
              <MapPin aria-hidden className="mt-0.5 size-4 shrink-0 text-brand" />
              {branch.address}
            </p>
          )}
        </div>
      </article>

      {status === "confirmed" && (
        <div className="space-y-2.5 rounded-2xl border bg-card/80 p-4 text-sm text-muted-foreground shadow-xs">
          <p className="flex items-start gap-2">
            <MessageCircle aria-hidden className="mt-0.5 size-4 shrink-0 text-brand" />
            <span>{t("success.whatsapp")}</span>
          </p>
          <p className="pl-6">{t("success.keepLink")}</p>
        </div>
      )}
      {branch.phone && tel && (
        <p className="text-center text-sm text-muted-foreground">
          {t.rich(inactive ? "success.callInactive" : "success.change", {
            phone: branch.phone,
            call: (chunks) => (
              <a href={`tel:${tel}`} className="font-medium text-primary underline-offset-4 hover:underline">
                {chunks}
              </a>
            ),
          })}
        </p>
      )}

      <div className="flex flex-col gap-2.5 sm:flex-row">
        {status === "confirmed" && (
          <Button type="button" variant="default" size="lg" onClick={() => void copyLink()} className="h-12 flex-1 rounded-xl text-base shadow-sm">
            {copied ? <Check aria-hidden className="size-4 animate-pop-bump" /> : <Copy aria-hidden className="size-4" />}
            {copied ? t("copied") : t("copyLink")}
          </Button>
        )}
        <Link href={`/book/${branch.slug}`} className={cn(buttonVariants({ variant: "outline", size: "lg" }), "h-12 flex-1 rounded-xl bg-card text-base")}>
          {t("success.again")}
        </Link>
      </div>
    </div>
  );
}
