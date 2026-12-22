"use client";

import { useTranslations } from "next-intl";
import { cn } from "@/lib/utils";
import { isLate, type ReservationView } from "../manage-types";

type Key = ReservationView["status"] | "late";

// 类名必须写成完整字面量，Tailwind 才能扫描到。
const badgeClass: Record<Key, string> = {
  confirmed: "bg-status-reserved-soft text-status-reserved-foreground",
  late: "bg-status-dining-soft text-status-dining-foreground",
  seated: "bg-status-dining-soft text-status-dining-foreground",
  completed: "bg-muted text-muted-foreground",
  cancelled: "bg-muted text-muted-foreground",
  no_show: "bg-destructive/10 text-destructive",
};
const dotClass: Record<Key, string> = {
  confirmed: "bg-status-reserved",
  late: "bg-status-dining",
  seated: "bg-status-dining",
  completed: "bg-status-free",
  cancelled: "bg-status-free",
  no_show: "bg-destructive",
};

export function StatusBadge({ r, now }: { r: ReservationView; now: number }) {
  const t = useTranslations("Reservations");
  const key: Key = isLate(r, now) ? "late" : r.status;
  return (
    <span className={cn("inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium", badgeClass[key])}>
      <span aria-hidden className={cn("size-1.5 rounded-full", dotClass[key])} />
      {t(`status.${key}`)}
    </span>
  );
}
