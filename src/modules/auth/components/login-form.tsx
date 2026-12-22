"use client";

import { Eye, EyeOff, LoaderCircle, Lock, Mail, TriangleAlert } from "lucide-react";
import { useTranslations } from "next-intl";
import { useSearchParams } from "next/navigation";
import { useActionState, useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
// 客户端组件直接引 actions（"use server" 文件），不经过模块出口：出口里还有只能在服务端用的代码。
import { loginAction, type LoginState } from "../actions";

const noSubscribe = () => () => {};

export function LoginForm() {
  const t = useTranslations("Auth");
  const next = useSearchParams().get("next") ?? "";
  const [state, formAction, pending] = useActionState<LoginState, FormData>(loginAction, {});
  const [showPassword, setShowPassword] = useState(false);
  // 会话 Cookie 带 Secure：用 http 打开局域网地址时浏览器会丢掉它，看起来登录成功、随后又跳回来。先说清楚。
  const insecure = useSyncExternalStore(noSubscribe, () => !window.isSecureContext, () => false);

  return (
    <form action={formAction} className="space-y-4" noValidate>
      <input type="hidden" name="next" value={next} />
      {insecure && (
        <p role="alert" className="flex items-start gap-2 rounded-2xl border border-status-dining/40 bg-status-dining-soft px-3 py-2.5 text-sm text-status-dining-foreground">
          <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
          {t("insecure")}
        </p>
      )}
      <div className="space-y-1.5">
        <Label htmlFor="email">{t("email")}</Label>
        <div className="relative">
          <Mail aria-hidden className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            id="email"
            name="email"
            type="email"
            autoComplete="username"
            inputMode="email"
            required
            defaultValue={state.email}
            aria-invalid={state.error ? true : undefined}
            className="h-11 rounded-xl bg-background/60 pl-10"
          />
        </div>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="password">{t("password")}</Label>
        <div className="relative">
          <Lock aria-hidden className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            id="password"
            name="password"
            type={showPassword ? "text" : "password"}
            autoComplete="current-password"
            required
            aria-invalid={state.error ? true : undefined}
            className="h-11 rounded-xl bg-background/60 pr-12 pl-10"
          />
          <button
            type="button"
            onClick={() => setShowPassword((v) => !v)}
            aria-label={showPassword ? t("hidePassword") : t("showPassword")}
            className="absolute top-1/2 right-0 flex size-11 -translate-y-1/2 items-center justify-center rounded-lg text-muted-foreground transition-colors outline-none hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            {showPassword ? <EyeOff aria-hidden className="size-4" /> : <Eye aria-hidden className="size-4" />}
          </button>
        </div>
      </div>

      <p role="alert" aria-live="polite" className="min-h-5 text-sm text-destructive">
        {state.error && t(`errors.${state.error}`)}
      </p>

      <Button type="submit" disabled={pending} className="h-11 w-full rounded-xl text-sm font-medium shadow-sm transition-all active:scale-[0.99]">
        {pending && <LoaderCircle aria-hidden className="size-4 animate-spin" />}
        {pending ? t("submitting") : t("submit")}
      </Button>
    </form>
  );
}
