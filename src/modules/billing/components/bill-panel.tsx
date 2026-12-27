"use client";

import { Banknote, CreditCard, RefreshCw, Wallet, type LucideIcon } from "lucide-react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { SessionExpired } from "@/components/session-expired";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { localize } from "@/i18n/localized-text";
import type { Locale } from "@/i18n/routing";
import { isSignedOut } from "@/lib/post-json";
import { cn } from "@/lib/utils";
import type { Floor, UnservedBatch } from "@/modules/branch-tables";
import type { BillActions, BillError, BillLoadResult, BillPayResult, BillView } from "../bill-types";
import { PAYMENT_METHODS, type PaymentMethod } from "../bill-types";

const methodIcon: Record<PaymentMethod, LucideIcon> = { cash: Banknote, card: CreditCard, other: Wallet };

export type BillLoadState = { kind: "bill"; bill: BillView } | { kind: "expired" } | { kind: "error"; error: BillError | "failed" };

/** 结账面板打开时读账单的结果归类：401 / 403 只记登录过期，不再同时报成「网络错误」。 */
export async function resolveBillLoad(load: () => Promise<BillLoadResult>): Promise<BillLoadState> {
  try {
    const r = await load();
    return r.ok ? { kind: "bill", bill: r.bill } : { kind: "error", error: r.error };
  } catch (e) {
    return isSignedOut(e) ? { kind: "expired" } : { kind: "error", error: "failed" };
  }
}

/**
 * 看板上「结账」面板的内容（放在 FloorSheet 的侧边面板里）：打开时现算一次账单（付款前每次都按最新下单重算），
 * 明细 → 小计 → 每项税费（带费率）→ 合计；选付款方式后「标记已付」，成功后会话关台（桌变待清台），面板关闭。
 * 点付款时带上界面看到的合计：期间账单变了则服务端不付款，直接刷新账单并提示，员工看过新合计再确认。
 * 应收 $0（没点菜或全退了，D36）：不列付款方式，只给「不用收款，关台」。
 */
export function BillPanel({
  sessionId,
  tableCode,
  actions,
  onFloor,
  onDismiss,
}: {
  sessionId: number;
  tableCode: string;
  actions: BillActions;
  /** 付款后服务端带回的最新桌态，看板用它覆盖当前画面。 */
  onFloor: (floor: Floor) => void;
  onDismiss: () => void;
}) {
  const t = useTranslations("Billing");
  const te = useTranslations("SessionExpired");
  const locale = useLocale() as Locale;
  const format = useFormatter();
  const money = (cents: number) => format.number(cents / 100, "price");
  const percent = (bp: number) => format.number(bp / 10_000, { style: "percent", maximumFractionDigits: 2 });

  const [bill, setBill] = useState<BillView | null>(null);
  const [error, setError] = useState<BillError | "failed" | null>(null);
  const [method, setMethod] = useState<PaymentMethod | null>(null);
  const [paying, setPaying] = useState(false);
  const [stale, setStale] = useState(false);
  // 厨房还有没出的单（D16）：服务端拒绝付款并给出列表；员工看过后点「仍然付款」才带 confirmUnserved 再付一次。
  const [unserved, setUnserved] = useState<UnservedBatch[] | null>(null);
  // 请求收到 401 / 403：不是网络问题，给重新登录的入口（和代点面板一致）。
  const [expired, setExpired] = useState(false);

  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let alive = true;
    void resolveBillLoad(() => actions.load(sessionId)).then((state) => {
      if (!alive) return;
      if (state.kind === "expired") setExpired(true);
      else if (state.kind === "error") setError(state.error);
      else {
        // 账单换了，之前看过的未出菜名单就作废：下次付款由服务端重新检查。
        setBill(state.bill);
        setUnserved(null);
      }
    });
    return () => {
      alive = false;
    };
  }, [actions, sessionId, attempt]);
  const retry = () => {
    setExpired(false);
    setError(null);
    setAttempt((a) => a + 1);
  };

  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  /** 发一次付款 / 关台。拿不到结果返回 null，并说清楚是登录失效还是连不上。 */
  const send = async <T,>(call: () => Promise<T>): Promise<T | null> => {
    setPaying(true);
    setExpired(false);
    try {
      return await call();
    } catch (e) {
      setExpired(isSignedOut(e));
      toast.error(isSignedOut(e) ? te("body") : t("failed"));
      return null;
    } finally {
      setPaying(false);
    }
  };

  const closeFree = async () => {
    const r = await send(() => actions.close(sessionId, false, unserved !== null));
    if (!r) return;
    onFloor(r.floor);
    // 和付款一样：面板在途中被关掉（返回键、关闭按钮），没关成不能悄无声息，也不能关掉后来打开的面板。
    if (!mounted.current) {
      if (r.ok) toast.success(t("closedFreeToast", { code: tableCode }));
      else toast.error(t("notClosedToast", { code: tableCode }));
      return;
    }
    if (r.ok) {
      toast.success(t("closedFreeToast", { code: tableCode }));
      return onDismiss();
    }
    if (r.error === "unserved") return setUnserved(r.unserved ?? []);
    // 期间桌上又下了单（unpaid）或状态变了：重新读账单。
    toast.error(t("changed"));
    setUnserved(null);
    retry();
  };

  // 早就付过、记的方式又和刚选的不一样：说清楚，别让人以为按自己选的记上了。方式相同（多半是断网重试）照常提示成功。
  const paidNotice = (r: Extract<BillPayResult, { ok: true }>) => {
    const amount = money(r.bill.totalCents);
    if (r.alreadyPaid && r.bill.paymentMethod && r.bill.paymentMethod !== method)
      toast.warning(t("alreadyPaidToast", { code: tableCode, amount, method: t(`methods.${r.bill.paymentMethod}`) }), { duration: 15_000 });
    else toast.success(t("paidToast", { code: tableCode, amount }));
  };

  const pay = async () => {
    if (!bill || !method) return;
    const r = await send(() => actions.pay(sessionId, method, bill.totalCents, unserved !== null));
    if (!r) return;
    onFloor(r.floor);
    // 面板在付款途中被关掉（返回键、关闭按钮）：没收成款不能悄无声息。
    // 这时也不调 onDismiss，免得关掉员工后来打开的另一张桌的面板。
    if (!mounted.current) {
      if (r.ok) paidNotice(r);
      else toast.error(t("notPaidToast", { code: tableCode }));
      return;
    }
    if (!r.ok && r.error === "unserved") return setUnserved(r.unserved);
    if (r.ok) {
      paidNotice(r);
      return onDismiss();
    }
    if (r.error === "stale") {
      setBill(r.bill);
      // 账单变了（多半是又下了单）：留着名单的话，下一次点付款会带着 confirmUnserved 直接关台，新加的菜从厨房消失。
      setUnserved(null);
      return setStale(true);
    }
    setError(r.error);
  };

  const rounds = bill ? [...new Set(bill.lines.map((l) => l.batchSeq))] : [];
  const paid = bill?.status === "paid";
  const free = bill !== null && !paid && bill.totalCents === 0;

  return (
    <>
      <SheetHeader className="pr-14">
        <SheetTitle>{t("title", { code: tableCode })}</SheetTitle>
        <SheetDescription>{t("description")}</SheetDescription>
      </SheetHeader>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 pb-2">
        {expired && <SessionExpired className="top-0" />}
        {error && (
          <div role="alert" className="space-y-3 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm">
            <p>{t(`errors.${error}`)}</p>
            {(error === "failed" || error === "badState") && (
              <Button variant="outline" className="h-10" onClick={retry}>
                <RefreshCw aria-hidden />
                {t("retry")}
              </Button>
            )}
          </div>
        )}

        {!bill && !error && !expired && (
          <div aria-busy className="space-y-3">
            <Skeleton className="h-5 w-1/3" />
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-24 w-full" />
          </div>
        )}

        {bill && (
          <>
            {unserved && unserved.length > 0 && (
              <div role="alert" className="space-y-2 rounded-lg border border-status-dining/50 bg-status-dining-soft p-3 text-sm text-status-dining-foreground">
                <p className="font-medium">{t("unservedTitle", { count: unserved.length })}</p>
                <ul className="space-y-1">
                  {unserved.map((b) => (
                    <li key={b.id}>
                      <span className="font-medium">{t("round", { n: b.seq })}</span>
                      {": "}
                      {b.lines.map((l) => `${l.quantity}× ${localize(l.name, locale)}`).join(", ")}
                    </li>
                  ))}
                </ul>
                <p>{t("unservedHint")}</p>
              </div>
            )}

            {stale && (
              <p role="alert" className="rounded-lg border border-status-dining/50 bg-status-dining-soft p-3 text-sm text-status-dining-foreground">
                {t("stale", { amount: money(bill.totalCents) })}
              </p>
            )}

            {bill.lines.length === 0 ? (
              <p className="rounded-2xl border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">{t("empty")}</p>
            ) : (
              rounds.map((round) => (
                <section key={round} aria-label={t("round", { n: round })} className="space-y-2">
                  <h3 className="text-xs font-medium text-muted-foreground">{t("round", { n: round })}</h3>
                  <ul className="divide-y rounded-lg border bg-card">
                    {bill.lines
                      .filter((l) => l.batchSeq === round)
                      .map((l, i) => (
                        <li key={i} className="flex items-start justify-between gap-3 px-3 py-2.5 text-sm">
                          <div className="min-w-0">
                            <p className="font-medium">
                              <span className="tabular-nums">{l.quantity}×</span> {localize(l.name, locale)}
                            </p>
                            {l.options.length > 0 && (
                              <p className="text-xs text-muted-foreground">{l.options.map((o) => localize(o.option, locale)).join(", ")}</p>
                            )}
                            {l.note && <p className="text-xs text-muted-foreground">{l.note}</p>}
                          </div>
                          <span className="shrink-0 tabular-nums">{money(l.lineTotalCents)}</span>
                        </li>
                      ))}
                  </ul>
                </section>
              ))
            )}

            <dl className="space-y-1.5 border-t pt-3 text-sm tabular-nums">
              <div className="flex justify-between gap-3">
                <dt className="text-muted-foreground">{t("subtotal")}</dt>
                <dd>{money(bill.subtotalCents)}</dd>
              </div>
              {bill.charges.map((c, i) => (
                <div key={i} className="flex justify-between gap-3">
                  <dt className="min-w-0 truncate text-muted-foreground">
                    {c.name} ({percent(c.rateBp)})
                  </dt>
                  <dd>{money(c.amountCents)}</dd>
                </div>
              ))}
              <div className="flex items-baseline justify-between gap-3 border-t pt-2 text-lg font-semibold">
                <dt>{t("total")}</dt>
                <dd data-testid="bill-total">{money(bill.totalCents)}</dd>
              </div>
            </dl>

            {free ? (
              <p className="rounded-lg bg-muted px-3 py-2 text-sm">{t("nothingDue")}</p>
            ) : paid ? (
              <p className="rounded-lg bg-muted px-3 py-2 text-sm">
                {t("paidInfo", { method: t(`methods.${bill.paymentMethod ?? "other"}`), time: bill.paidAt ? format.dateTime(new Date(bill.paidAt), "time") : "" })}
              </p>
            ) : (
              <fieldset className="space-y-2">
                <legend className="text-sm font-medium">{t("payWith")}</legend>
                {/* 原生单选框（方向键可切换）：透明铺满整格，点哪里都是点它 */}
                <div className="grid grid-cols-3 gap-2">
                  {PAYMENT_METHODS.map((m) => {
                    const Icon = methodIcon[m];
                    return (
                      <label
                        key={m}
                        className={cn(
                          "relative flex h-14 cursor-pointer flex-col items-center justify-center gap-1 rounded-lg border text-sm font-medium transition-colors has-focus-visible:ring-3 has-focus-visible:ring-ring/50",
                          method === m ? "border-primary bg-brand-soft text-foreground ring-1 ring-primary" : "bg-card text-muted-foreground hover:text-foreground",
                        )}
                      >
                        <input type="radio" name={`pay-method-${sessionId}`} className="absolute inset-0 size-full cursor-pointer appearance-none opacity-0" checked={method === m} onChange={() => setMethod(m)} />
                        <Icon aria-hidden className="size-4" />
                        {t(`methods.${m}`)}
                      </label>
                    );
                  })}
                </div>
              </fieldset>
            )}
          </>
        )}
      </div>

      <SheetFooter>
        {free ? (
          <Button type="button" className="h-11" disabled={paying} onClick={() => void closeFree()}>
            {t("closeFree")}
          </Button>
        ) : (
          bill &&
          !paid && (
            <Button type="button" className="h-11" disabled={!method || paying} onClick={() => void pay()}>
              {!method ? t("pickMethod") : unserved !== null ? t("payAnyway", { amount: money(bill.totalCents) }) : t("markPaid", { amount: money(bill.totalCents) })}
            </Button>
          )
        )}
        <Button type="button" variant="ghost" className="h-11" onClick={onDismiss}>
          {t("back")}
        </Button>
      </SheetFooter>
    </>
  );
}
