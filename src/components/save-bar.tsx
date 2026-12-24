"use client";

import { Check, CircleAlert } from "lucide-react";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { focusFirstInvalid, useUnsavedWarning } from "./unsaved";

/**
 * 设置表单统一的保存区：左边说现在的状态（已保存 / 有改动 / 有几处要改），右边撤销和保存。
 * 没有可保存的东西时按钮不可点；有改动时贴在屏幕底部，长表单不用滚到底。表单根元素要带 data-settings-form。
 */
export function SaveBar({
  dirty,
  changed = dirty,
  unconfirmed,
  cancel,
  pending,
  problems = 0,
  label,
  onSave,
  onDiscard,
  inline,
}: {
  /** 保存按钮能不能点（改过了，或者是新建 / 待确认这种没改也能提交的情况）。 */
  dirty: boolean;
  /** 用户动过没有：决定状态文字、撤销按钮和离开前提醒。默认等于 dirty。 */
  changed?: boolean;
  /** 默认值还没人确认过（开店清单的规则、税费）。 */
  unconfirmed?: boolean;
  /** 新建页的「取消」链接，放在保存按钮左边。 */
  cancel?: ReactNode;
  pending: boolean;
  /** 不合法的地方有几处：按保存时不提交，焦点跳到第一处。 */
  problems?: number;
  label: string;
  /** 不给就是 type="submit"。 */
  onSave?: () => void;
  onDiscard?: () => void;
  /** 在侧面板里：不吸底。 */
  inline?: boolean;
}) {
  const t = useTranslations("SaveBar");
  useUnsavedWarning(changed);
  const state = pending ? "saving" : changed ? (problems > 0 ? "fix" : "unsaved") : unconfirmed ? "unconfirmed" : dirty ? null : "saved";

  return (
    <div
      className={cn(
        "flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t pt-3",
        !inline && "pb-3",
        !inline && changed && "sticky bottom-[calc(3.75rem+env(safe-area-inset-bottom))] z-20 -mx-2 rounded-t-xl bg-background/95 px-2 shadow-[0_-4px_12px_-8px] shadow-foreground/20 backdrop-blur lg:bottom-0",
      )}
    >
      <p role="status" className={cn("flex items-center gap-1.5 text-sm", state === "fix" ? "text-destructive" : "text-muted-foreground")}>
        {state === "saved" && <Check aria-hidden className="size-4 text-brand" />}
        {state === "fix" && <CircleAlert aria-hidden className="size-4" />}
        {state && t(state, { count: problems })}
      </p>
      <div className="ml-auto flex items-center gap-2">
        {cancel}
        {changed && onDiscard && (
          <Button type="button" variant="ghost" className="h-11" disabled={pending} onClick={onDiscard}>
            {t("discard")}
          </Button>
        )}
        <Button
          type={onSave ? "button" : "submit"}
          className="h-11 min-w-28"
          disabled={!dirty || pending}
          onClick={(e) => {
            if (problems > 0) {
              e.preventDefault();
              focusFirstInvalid(e.currentTarget.closest("[data-settings-form]"));
              return;
            }
            onSave?.();
          }}
        >
          {pending ? t("saving") : label}
        </Button>
      </div>
    </div>
  );
}
