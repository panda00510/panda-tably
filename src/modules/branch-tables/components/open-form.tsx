"use client";

import { Minus, Plus } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useId, useState } from "react";
import { FormField } from "@/components/form-section";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { formatDuration } from "@/lib/duration";
import { seatsLabel, type FloorTable } from "../board";

const MIN_SHORTEN = 15; // 比这更短的空档不值得开台，只提示换桌（和服务端 durationMinutes 下限一致）
const selectClass =
  "h-11 w-full rounded-lg border border-input bg-background px-3 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50";

/** 散客开台表单。 */
export function OpenForm({
  table,
  now,
  booked,
  defaultDurationMinutes,
  onSubmit,
  onCancel,
}: {
  table: FloorTable;
  now: number;
  booked?: { startsAt: number | null };
  defaultDurationMinutes: number;
  onSubmit: (input: { partySize: number | null; durationMinutes: number }) => void;
  onCancel: () => void;
}) {
  const t = useTranslations("FloorBoard");
  const format = useFormatter();
  const td = useTranslations("Duration");
  const uid = useId();
  // 默认人数 = 这张桌最常见的一拨：2 位，小桌 / 大桌按容量收进范围里。点开台、点确认就能开。
  const [guests, setGuests] = useState(String(Math.min(Math.max(2, table.capacityMin), table.capacityMax)));
  const step = (by: number) => setGuests((g) => String(Math.min(100, Math.max(1, (/^\d+$/.test(g.trim()) ? Number(g) : 0) + by))));
  const [duration, setDuration] = useState(String(defaultDurationMinutes));
  const [submitted, setSubmitted] = useState(false);

  const options = [...new Set([45, 60, 90, 120, 150, 180, defaultDurationMinutes])].sort((a, b) => a - b);
  const guestsInvalid = guests.trim() !== "" && !(/^\d{1,3}$/.test(guests.trim()) && Number(guests) >= 1 && Number(guests) <= 100);
  const over = !guestsInvalid && Number(guests) > table.capacityMax; // 只提醒、不拦：加张椅子是现场的事
  // 冲突提示里的「缩短到订座前」：只有订座还没开始、且空档够长才给。
  const gap = booked?.startsAt != null ? Math.floor((booked.startsAt - now) / 60_000) : null;
  const canShorten = gap !== null && gap >= MIN_SHORTEN;

  const submit = (durationMinutes: number) => {
    setSubmitted(true);
    if (guestsInvalid) return;
    onSubmit({ partySize: guests.trim() === "" ? null : Number(guests), durationMinutes });
  };

  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        submit(Number(duration));
      }}
      className="flex min-h-0 flex-1 flex-col"
    >
      <SheetHeader className="pr-14">
        <SheetTitle>{t("openTitle", { code: table.code })}</SheetTitle>
        <SheetDescription>{t("openBody", { seats: seatsLabel(table) })}</SheetDescription>
      </SheetHeader>
      <div className="flex-1 space-y-4 overflow-y-auto px-4">
        {booked && (
          <div role="alert" className="space-y-2 rounded-lg border border-status-reserved/40 bg-status-reserved-soft p-3 text-sm text-status-reserved-foreground">
            <p>
              {booked.startsAt === null
                ? t("bookedUnknown", { code: table.code })
                : booked.startsAt <= now
                  ? t("bookedNow", { code: table.code })
                  : t("bookedLater", { code: table.code, time: format.dateTime(new Date(booked.startsAt), "time") })}
            </p>
            {canShorten && (
              <Button type="button" variant="outline" className="h-11 w-full" onClick={() => submit(gap)}>
                {t("seatShorter", { duration: formatDuration(td, gap) })}
              </Button>
            )}
          </div>
        )}
        <FormField id={`${uid}-guests`} label={t("guests")} hint={t("guestsHint")} error={submitted && guestsInvalid && t("guestsInvalid")}>
          <div className="flex gap-2">
            <Button type="button" variant="outline" className="size-11" aria-label={t("guestsLess")} onClick={() => step(-1)}>
              <Minus aria-hidden />
            </Button>
            <Input
              id={`${uid}-guests`}
              inputMode="numeric"
              autoComplete="off"
              value={guests}
              onChange={(e) => setGuests(e.target.value)}
              aria-invalid={submitted && guestsInvalid ? true : undefined}
              className="h-11 flex-1 text-center text-base tabular-nums"
            />
            <Button type="button" variant="outline" className="size-11" aria-label={t("guestsMore")} onClick={() => step(1)}>
              <Plus aria-hidden />
            </Button>
          </div>
        </FormField>
        {over && (
          <p role="status" className="rounded-lg border border-status-dining/40 bg-status-dining-soft p-3 text-sm text-status-dining-foreground">
            {t("overSeats", { code: table.code, count: table.capacityMax, party: Number(guests) })}
          </p>
        )}
        <FormField id={`${uid}-duration`} label={t("duration")} hint={t("durationHint")}>
          <select id={`${uid}-duration`} value={duration} onChange={(e) => setDuration(e.target.value)} className={selectClass}>
            {options.map((m) => (
              <option key={m} value={m}>
                {formatDuration(td, m)}
              </option>
            ))}
          </select>
        </FormField>
      </div>
      <SheetFooter>
        <Button type="submit" className="h-11">
          {t("openAction")}
        </Button>
        <Button type="button" variant="ghost" className="h-11" onClick={onCancel}>
          {t("cancel")}
        </Button>
      </SheetFooter>
    </form>
  );
}
