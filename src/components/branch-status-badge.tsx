import { useTranslations } from "next-intl";
import { cn } from "@/lib/utils";

/** 门店当前状态：营业中 / 休息中（按营业时段算）/ 已停业（门店被停用）。 */
export function BranchStatusBadge({ status }: { status: "open" | "closed" | "paused" }) {
  const t = useTranslations("BranchStatus");
  return (
    <span
      className={cn(
        "inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium",
        status === "open" ? "bg-brand-soft text-brand ring-1 ring-primary/15" : "bg-muted text-muted-foreground",
      )}
    >
      <span className="relative flex size-1.5">
        {status === "open" && (
          <span aria-hidden className="absolute inline-flex size-full animate-ping rounded-full bg-brand opacity-65 motion-reduce:animate-none" />
        )}
        <span aria-hidden className={cn("relative inline-flex size-1.5 rounded-full", status === "open" ? "bg-brand" : "bg-muted-foreground/50")} />
      </span>
      {t(status)}
    </span>
  );
}
