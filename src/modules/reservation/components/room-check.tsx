"use client";

// 「七点四位有没有？」：选人数和时间，当场回答；有位一点就新建，没位给最近的时间。
import { CircleCheck, CircleX, Loader2 } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { nearestSlots } from "../availability";
import { slotTimes, type Timeline } from "../timeline-layout";

const selectClass =
  "h-11 cursor-pointer rounded-lg border border-input bg-background px-3 text-sm font-medium tabular-nums outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50";

export function RoomCheck({
  date,
  now,
  timeZone,
  data,
  version,
  room,
  onBook,
}: {
  date: string;
  now: number;
  timeZone: string;
  data: Timeline;
  /** 预订变了（新订了一单等）就换一个值，重新问一次。 */
  version: string;
  room: (date: string, partySize: number) => Promise<number[]>;
  onBook: (startAt: number, partySize: number) => void;
}) {
  const t = useTranslations("Reservations.room");
  const format = useFormatter();
  const [party, setParty] = useState(2);
  const [picked, setPicked] = useState<number | null>(null);
  const [answer, setAnswer] = useState<{ key: string; slots: number[] | null } | null>(null);

  const times = slotTimes(data, now);
  const want = picked !== null && times.includes(picked) ? picked : null;
  const largest = Math.max(0, ...data.tables.map((x) => x.capacityMax));
  const tooBig = party > largest;
  const key = `${date}|${party}|${want}|${version}`;
  const time = (ms: number) => format.dateTime(new Date(ms), "time", { timeZone });

  useEffect(() => {
    if (want === null || tooBig) return;
    let stale = false;
    room(date, party).then(
      (slots) => !stale && setAnswer({ key, slots }),
      () => !stale && setAnswer({ key, slots: null }),
    );
    return () => {
      stale = true;
    };
  }, [key, date, party, want, tooBig, room]);

  const ready = answer?.key === key ? answer : null;
  const note = (text: string) => <p className="text-sm text-muted-foreground">{text}</p>;

  const result = () => {
    if (data.open.length === 0) return note(t("closed"));
    if (times.length === 0) return note(t("over"));
    if (tooBig) return note(t("tooBig", { count: party, max: largest }));
    if (want === null) return null;
    if (!ready)
      return (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 aria-hidden className="size-4 animate-spin motion-reduce:animate-none" />
          {t("checking")}
        </p>
      );
    if (ready.slots === null) return note(t("failed"));
    if (ready.slots.includes(want))
      return (
        <div className="flex flex-wrap items-center gap-2">
          <p className="flex items-center gap-1.5 text-sm font-medium">
            <CircleCheck aria-hidden className="size-4 text-brand" />
            {t("yes", { time: time(want), count: party })}
          </p>
          <Button type="button" className="h-11 px-3.5" onClick={() => onBook(want, party)}>
            {t("book", { time: time(want) })}
          </Button>
        </div>
      );
    const near = nearestSlots(ready.slots.map((ms) => new Date(ms)), new Date(want));
    if (near.length === 0) return note(t("none", { count: party }));
    return (
      <div className="flex flex-wrap items-center gap-2">
        <p className="flex items-center gap-1.5 text-sm font-medium">
          <CircleX aria-hidden className="size-4 text-destructive" />
          {t("no", { time: time(want) })}
        </p>
        {near.map((d) => (
          <Button key={d.getTime()} type="button" variant="outline" className="h-11 px-3.5 tabular-nums" onClick={() => onBook(d.getTime(), party)}>
            {time(d.getTime())}
          </Button>
        ))}
      </div>
    );
  };

  return (
    <section aria-label={t("title")} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-2xl border bg-card py-0.5 pr-0.5 pl-3 shadow-xs">
      <h2 className="text-sm font-semibold">{t("title")}</h2>
      {data.open.length > 0 && times.length > 0 && (
        <div className="flex items-center gap-2">
          <select aria-label={t("party")} value={party} onChange={(e) => setParty(Number(e.target.value))} className={selectClass}>
            {Array.from({ length: Math.max(12, largest + 1) }, (_, i) => i + 1).map((n) => (
              <option key={n} value={n}>
                {t("guests", { count: n })}
              </option>
            ))}
          </select>
          <select aria-label={t("time")} value={want ?? ""} onChange={(e) => setPicked(e.target.value ? Number(e.target.value) : null)} className={selectClass}>
            <option value="">{t("pickTime")}</option>
            {times.map((ms) => (
              <option key={ms} value={ms}>
                {time(ms)}
              </option>
            ))}
          </select>
        </div>
      )}
      <div aria-live="polite" className="min-w-0">
        {result()}
      </div>
    </section>
  );
}
