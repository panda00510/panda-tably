"use client";

import { Eye, EyeOff, Loader2 } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useId, useState, useTransition, type ReactNode } from "react";
import { toast } from "sonner";
import { FormField } from "@/components/form-section";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { routing, type Locale } from "@/i18n/routing";
import type { StaffRole } from "../schema";
import { createStaffAction, resetStaffPasswordAction, setStaffActiveAction, updateStaffAction } from "../staff-actions";
import type { StaffAdminError } from "../staff-admin";
import type { StaffRow } from "./staff-manager";

// 语种名用该语种自己的写法显示（English / 中文），新增语种无需改这里。
const nativeName = (l: Locale) => new Intl.DisplayNames([l], { type: "language" }).of(l) ?? l;
const selectClass =
  "h-10 w-full rounded-lg border border-input bg-background px-3 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-60 aria-invalid:border-destructive";

export type BranchOption = { id: number; name: string };
type Result = { ok: true } | { ok: false; error: StaffAdminError };

/** 提交按钮 + 取消 + 错误提示：三种面板共用。error 用 role=alert 朗读。 */
function PanelShell({ title, description, error, children, footer }: { title: ReactNode; description: ReactNode; error: ReactNode; children: ReactNode; footer: ReactNode }) {
  return (
    <>
      <SheetHeader className="pr-14">
        <SheetTitle>{title}</SheetTitle>
        <SheetDescription>{description}</SheetDescription>
      </SheetHeader>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 pb-2">
        {error && (
          <div role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
            {error}
          </div>
        )}
        {children}
      </div>
      <SheetFooter>{footer}</SheetFooter>
    </>
  );
}

/** 调 server action 的公共流程：成功 → 提示并关闭；失败 → 面板里显示原因（action 自己抛异常 = 网络 / 服务端错误）。 */
function useSubmit(onDone: () => void, successKey: "created" | "updated" | "disabled" | "enabled" | "passwordReset") {
  const t = useTranslations("StaffAdmin");
  const [code, setCode] = useState<StaffAdminError | "failed" | null>(null);
  const [pending, startTransition] = useTransition();
  const submit = (call: () => Promise<Result>) =>
    startTransition(async () => {
      setCode(null);
      try {
        const result = await call();
        if (result.ok) {
          toast.success(t(`toast.${successKey}`));
          onDone();
        } else setCode(result.error);
      } catch {
        setCode("failed");
      }
    });
  return { error: code, message: code && t(`errors.${code}`), pending, submit };
}

function PasswordField({ id, value, onChange }: { id: string; value: string; onChange: (v: string) => void }) {
  const t = useTranslations("StaffAdmin");
  const [shown, setShown] = useState(false);
  return (
    <FormField id={id} label={t("password")} hint={t("passwordHint")}>
      <div className="relative">
        <Input
          id={id}
          type={shown ? "text" : "password"}
          autoComplete="new-password"
          spellCheck={false}
          minLength={10}
          maxLength={128}
          required
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="h-10 pr-11"
        />
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-pressed={shown}
          aria-label={shown ? t("hideChars") : t("showChars")}
          title={shown ? t("hideChars") : t("showChars")}
          onClick={() => setShown((s) => !s)}
          className="absolute top-0.5 right-0.5 size-9 text-muted-foreground"
        >
          {shown ? <EyeOff aria-hidden /> : <Eye aria-hidden />}
        </Button>
      </div>
    </FormField>
  );
}

export function StaffFormPanel({
  row,
  roles,
  branches,
  lockedBranchId,
  onDone,
  onReload,
}: {
  /** 有值 = 编辑这个账号；没有 = 新建。 */
  row: StaffRow | null;
  roles: StaffRole[];
  branches: BranchOption[];
  lockedBranchId: number | null;
  onDone: () => void;
  /** 编辑时：丢掉面板里填的内容，按列表里的最新数据重开。 */
  onReload?: () => void;
}) {
  const t = useTranslations("StaffAdmin");
  const roleName = useTranslations("Roles");
  const uid = useId();
  const uiLocale = useLocale(); // 新账号的语言默认跟当前界面一致
  const editing = row !== null;
  const roleChoices = row && !roles.includes(row.role) ? [row.role, ...roles] : roles;

  const [name, setName] = useState(row?.name ?? "");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<StaffRole>(row?.role ?? roleChoices[roleChoices.length - 1]!);
  const [branchId, setBranchId] = useState<number | null>(row?.branchId ?? lockedBranchId ?? branches[0]?.id ?? null);
  const [locale, setLocale] = useState(row?.locale ?? uiLocale);
  // 打开面板时看到的值：保存时带上，别人在这之后改过就拒绝。列表刷新不更新它。
  const [opened] = useState(row && { name: row.name, role: row.role, branchId: row.branchId, locale: row.locale });
  const { error, message, pending, submit } = useSubmit(onDone, editing ? "updated" : "created");

  const needsBranch = role !== "hq_admin";
  const selfLocked = row?.isSelf === true; // 不能改自己的角色和门店，免得把自己降级
  const roleLocked = selfLocked || roleChoices.length === 1;
  const branchLocked = selfLocked || lockedBranchId !== null;
  const effectiveBranch = needsBranch ? branchId : null;

  const onSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    submit(() =>
      row
        ? updateStaffAction(row.id, { name, role, branchId: effectiveBranch, locale, opened })
        : createStaffAction({ email, name, password, role, branchId: effectiveBranch, locale }),
    );
  };

  return (
    <form onSubmit={onSubmit} className="flex min-h-0 flex-1 flex-col">
      <PanelShell
        title={row ? t("editTitle", { name: row.name }) : t("createTitle")}
        description={row ? t("editDescription") : t("createDescription")}
        error={
          error === "email_taken" ? null : error === "changed" ? ( // 邮箱重复在邮箱字段下面显示
            <>
              <p>{message}</p>
              <Button type="button" variant="outline" className="mt-2 h-11" onClick={onReload}>
                {t("reload")}
              </Button>
            </>
          ) : (
            message
          )
        }
        footer={
          <>
            <Button type="submit" disabled={pending} className="h-11">
              {pending && <Loader2 aria-hidden className="animate-spin motion-reduce:animate-none" />}
              {editing ? (pending ? t("saving") : t("save")) : pending ? t("creating") : t("create")}
            </Button>
            <Button type="button" variant="ghost" className="h-11" onClick={onDone}>
              {t("cancel")}
            </Button>
          </>
        }
      >
        <FormField id={`${uid}-name`} label={t("name")}>
          <Input id={`${uid}-name`} required maxLength={100} autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} className="h-10" />
        </FormField>
        {editing ? (
          <FormField id={`${uid}-email`} label={t("email")} hint={t("emailLocked")}>
            <Input id={`${uid}-email`} value={row.email} readOnly disabled className="h-10" />
          </FormField>
        ) : (
          <FormField id={`${uid}-email`} label={t("email")} error={error === "email_taken" && t("errors.email_taken")}>
            <Input
              id={`${uid}-email`}
              type="email"
              required
              autoComplete="off"
              inputMode="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              aria-invalid={error === "email_taken" || undefined}
              className="h-10"
            />
          </FormField>
        )}
        <FormField id={`${uid}-role`} label={t("role")} hint={selfLocked ? t("selfRoleHint") : undefined}>
          <select
            id={`${uid}-role`}
            value={role}
            disabled={roleLocked}
            onChange={(e) => setRole(e.target.value as StaffRole)}
            className={selectClass}
          >
            {roleChoices.map((r) => (
              <option key={r} value={r}>
                {roleName(r)}
              </option>
            ))}
          </select>
        </FormField>
        {needsBranch && (
          <FormField id={`${uid}-branch`} label={t("branch")}>
            <select
              id={`${uid}-branch`}
              value={branchId ?? ""}
              disabled={branchLocked}
              required
              onChange={(e) => setBranchId(Number(e.target.value))}
              className={selectClass}
            >
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </FormField>
        )}
        <FormField id={`${uid}-locale`} label={t("language")} hint={t("languageHint")}>
          <select id={`${uid}-locale`} value={locale} onChange={(e) => setLocale(e.target.value)} className={selectClass}>
            {routing.locales.map((l) => (
              <option key={l} value={l}>
                {nativeName(l)}
              </option>
            ))}
          </select>
        </FormField>
        {!editing && <PasswordField id={`${uid}-password`} value={password} onChange={setPassword} />}
      </PanelShell>
    </form>
  );
}

export function ResetPasswordPanel({ row, onDone }: { row: StaffRow; onDone: () => void }) {
  const t = useTranslations("StaffAdmin");
  const uid = useId();
  const [password, setPassword] = useState("");
  const { message, pending, submit } = useSubmit(onDone, "passwordReset");

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        submit(() => resetStaffPasswordAction(row.id, password));
      }}
      className="flex min-h-0 flex-1 flex-col"
    >
      <PanelShell
        title={t("resetTitle", { name: row.name })}
        description={row.isSelf ? t("resetBodySelf") : t("resetBody")}
        error={message}
        footer={
          <>
            <Button type="submit" disabled={pending || password.length < 10} className="h-11">
              {pending && <Loader2 aria-hidden className="animate-spin motion-reduce:animate-none" />}
              {t("resetAction")}
            </Button>
            <Button type="button" variant="ghost" className="h-11" onClick={onDone}>
              {t("cancel")}
            </Button>
          </>
        }
      >
        <PasswordField id={`${uid}-password`} value={password} onChange={setPassword} />
      </PanelShell>
    </form>
  );
}

export function ToggleActivePanel({ row, onDone }: { row: StaffRow; onDone: () => void }) {
  const t = useTranslations("StaffAdmin");
  const [disabling] = useState(row.isActive); // 提交成功后列表刷新、isActive 翻转，面板还在播放关闭动画，文案不能跟着变
  const { message, pending, submit } = useSubmit(onDone, disabling ? "disabled" : "enabled");

  return (
    <PanelShell
      title={disabling ? t("disableTitle", { name: row.name }) : t("enableTitle", { name: row.name })}
      description={disabling ? t("disableBody") : t("enableBody")}
      error={message}
      footer={
        <>
          <Button
            type="button"
            variant={disabling ? "destructive" : "default"}
            disabled={pending}
            className="h-11"
            onClick={() => submit(() => setStaffActiveAction(row.id, !disabling))}
          >
            {pending && <Loader2 aria-hidden className="animate-spin motion-reduce:animate-none" />}
            {disabling ? t("disableAction") : t("enableAction")}
          </Button>
          <Button type="button" variant="ghost" className="h-11" onClick={onDone}>
            {disabling ? t("keepActive") : t("cancel")}
          </Button>
        </>
      }
    >
      <div />
    </PanelShell>
  );
}
