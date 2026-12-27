"use client";

import { ArchiveRestore, LayoutGrid, X } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useId, useState, useTransition } from "react";
import { toast } from "sonner";
import { FormField } from "@/components/form-section";
import { SaveBar } from "@/components/save-bar";
import { confirmLeave, focusFirstInvalid } from "@/components/unsaved";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { tableGuestPath } from "../qr";
import type { TablesActionResult } from "../form-errors";
import { QrBlock } from "./qr-block";

export type PanelTable = {
  id: number;
  areaId: number;
  code: string;
  capacityMin: number;
  capacityMax: number;
  isActive: boolean;
  placed: boolean;
  qrToken: string;
};
export type TableInput = { areaId: number; code: string; capacityMin: number; capacityMax: number };
/** 改桌：连同打开时看到的值一起送，服务端只写改过的字段。 */
export type TableEdit = TableInput & { opened?: TableInput };
export type PanelActions = {
  createTable: (input: TableInput) => Promise<TablesActionResult>;
  updateTable: (id: number, input: TableEdit) => Promise<TablesActionResult>;
  setActive: (id: number, isActive: boolean) => Promise<TablesActionResult>;
  placeTable: (id: number) => Promise<TablesActionResult>;
  regenerateQr: (id: number) => Promise<TablesActionResult>;
};
export type PanelMode = { kind: "new"; areaId: number } | { kind: "edit"; table: PanelTable };

const selectClass =
  "h-11 w-full rounded-lg border border-input bg-background px-3 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive";

const isCount = (s: string) => /^\d{1,3}$/.test(s) && Number(s) >= 1 && Number(s) <= 100;

/**
 * 右侧面板：新建 / 编辑一张桌（桌号、区域、容量），以及二维码、归档与恢复。
 * 别处改了这张桌时不重新挂载：没动过的格子跟上新值，填到一半的和报错留着。
 */
export function TablePanel({
  mode,
  areas,
  guestBase,
  printHref,
  actions,
  onSaved,
  onClose,
}: {
  mode: PanelMode;
  areas: { id: number; label: string }[];
  guestBase: string;
  printHref: (tableId: number) => string;
  actions: PanelActions;
  onSaved: (id: number) => void;
  onClose: () => void;
}) {
  const t = useTranslations("TablesEditor");
  const format = useFormatter();
  const uid = useId();
  const table = mode.kind === "edit" ? mode.table : null;
  const [code, setCode] = useState(table?.code ?? "");
  const [areaId, setAreaId] = useState(String(table?.areaId ?? (mode.kind === "new" ? mode.areaId : "")));
  const [min, setMin] = useState(String(table?.capacityMin ?? 1));
  const [max, setMax] = useState(table ? String(table.capacityMax) : "");
  const [submitted, setSubmitted] = useState(false);
  const [serverError, setServerError] = useState<{ field: "code" | "capacity"; message: string } | null>(null);
  const [pending, startTransition] = useTransition();
  const [confirmArchive, setConfirmArchive] = useState(false);
  const [seen, setSeen] = useState(table);
  if (table && seen && (table.code !== seen.code || table.areaId !== seen.areaId || table.capacityMin !== seen.capacityMin || table.capacityMax !== seen.capacityMax)) {
    setSeen(table);
    if (code.trim() === seen.code) setCode(table.code);
    if (areaId === String(seen.areaId)) setAreaId(String(table.areaId));
    if (min === String(seen.capacityMin)) setMin(String(table.capacityMin));
    if (max === String(seen.capacityMax)) setMax(String(table.capacityMax));
  }

  const archived = table !== null && !table.isActive;
  const errors = {
    code: code.trim() === "" ? t("errors.codeRequired") : code.trim().length > 20 ? t("errors.codeLong") : null,
    min: isCount(min) ? null : t("errors.capacityRange"),
    max: !isCount(max) ? t("errors.capacityRange") : isCount(min) && Number(max) < Number(min) ? t("errors.capacityOrder") : null,
  };
  const problems = [errors.code, errors.min, errors.max].filter(Boolean).length;
  const invalid = problems > 0;
  const dirty =
    !table || code.trim() !== table.code || areaId !== String(table.areaId) || min !== String(table.capacityMin) || max !== String(table.capacityMax);
  // 新桌：动过任何一格才算「有没保存的东西」。
  const changed = table ? dirty : code !== "" || max !== "" || min !== "1";
  const discard = () => {
    setCode(table?.code ?? "");
    setAreaId(String(table?.areaId ?? (mode.kind === "new" ? mode.areaId : "")));
    setMin(String(table?.capacityMin ?? 1));
    setMax(table ? String(table.capacityMax) : "");
    setSubmitted(false);
    setServerError(null);
  };

  const run = (op: () => Promise<TablesActionResult>, done: (r: Extract<TablesActionResult, { ok: true }>) => void, failed?: string) =>
    startTransition(async () => {
      const result = await op().catch(() => null);
      if (result?.ok) return done(result);
      if (result && !result.ok && result.error === "codeTaken") setServerError({ field: "code", message: t("errors.codeTaken") });
      else if (result && !result.ok && result.error === "invalid")
        setServerError({ field: result.fields?.includes("code") ? "code" : "capacity", message: t("errors.invalid") });
      else if (result && !result.ok && result.error === "tooSmall") {
        const at = new Date(result.at!);
        setServerError({ field: "capacity", message: t("errors.tooSmall", { count: result.count!, time: `${format.dateTime(at, "date")} ${format.dateTime(at, "time")}` }) });
      } else toast.error(failed ?? (result && !result.ok ? t(`errors.${result.error}`) : t("errors.failed")));
    });

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitted(true);
    setServerError(null);
    if (invalid) return focusFirstInvalid(e.currentTarget as Element);
    const input: TableInput = { areaId: Number(areaId), code: code.trim(), capacityMin: Number(min), capacityMax: Number(max) };
    run(
      () =>
        table
          ? // 没动过的格子总是跟着 table（见上），所以和它比就知道员工改了哪几格。
            actions.updateTable(table.id, { ...input, opened: { areaId: table.areaId, code: table.code, capacityMin: table.capacityMin, capacityMax: table.capacityMax } })
          : actions.createTable(input),
      (r) => {
        setCode(input.code);
        setMin(String(input.capacityMin));
        setMax(String(input.capacityMax));
        setSubmitted(false);
        toast.success(t(table ? "tableSaved" : "tableCreated", { code: input.code }));
        onSaved(r.id ?? table!.id);
      },
    );
  };

  const field = (name: "code" | "min" | "max") =>
    (submitted ? errors[name] : null) || (name === "code" && serverError?.field === "code" ? serverError.message : false);
  const capacityServerError = serverError?.field === "capacity" ? serverError.message : null;

  return (
    <aside aria-label={table ? t("editTable", { code: table.code }) : t("newTable")} className="min-w-0 space-y-5 rounded-2xl border bg-card p-4 sm:p-5">
      <div className="flex items-center justify-between gap-2">
        <h2 className="truncate text-sm font-semibold">{table ? t("editTable", { code: table.code }) : t("newTable")}</h2>
        <Button variant="ghost" size="icon" className="-my-2 -mr-2 size-11 text-muted-foreground" aria-label={t("close")} onClick={() => confirmLeave() && onClose()}>
          <X />
        </Button>
      </div>

      {archived ? (
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">{t("archivedNote", { seats: `${table.capacityMin}–${table.capacityMax}` })}</p>
          <Button
            className="h-11"
            disabled={pending}
            onClick={() =>
              run(
                () => actions.setActive(table.id, true),
                () => toast.success(t("restored", { code: table.code })),
              )
            }
          >
            <ArchiveRestore aria-hidden />
            {t("restore")}
          </Button>
        </div>
      ) : (
        <form onSubmit={submit} noValidate data-settings-form className="space-y-4">
          <FormField id={`${uid}-code`} label={t("code")} hint={t("codeHint")} error={field("code")}>
            <Input
              id={`${uid}-code`}
              value={code}
              onChange={(e) => setCode(e.target.value)}
              maxLength={40}
              autoFocus={!table}
              autoComplete="off"
              aria-invalid={Boolean(field("code")) || undefined}
              className="h-11"
            />
          </FormField>

          <FormField id={`${uid}-area`} label={t("area")} hint={table && String(table.areaId) !== areaId ? t("areaChangeHint") : undefined}>
            <select id={`${uid}-area`} value={areaId} onChange={(e) => setAreaId(e.target.value)} className={selectClass}>
              {areas.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.label}
                </option>
              ))}
            </select>
          </FormField>

          <div className="grid grid-cols-2 gap-3">
            <FormField id={`${uid}-min`} label={t("capacityMin")} error={field("min")} unit={t("seatsUnit")}>
              <Input
                id={`${uid}-min`}
                type="number"
                inputMode="numeric"
                min={1}
                max={100}
                value={min}
                onChange={(e) => setMin(e.target.value)}
                aria-invalid={Boolean(field("min")) || undefined}
                className="h-11"
              />
            </FormField>
            <FormField id={`${uid}-max`} label={t("capacityMax")} error={field("max") || capacityServerError || false} unit={t("seatsUnit")}>
              <Input
                id={`${uid}-max`}
                type="number"
                inputMode="numeric"
                min={1}
                max={100}
                value={max}
                onChange={(e) => setMax(e.target.value)}
                aria-invalid={Boolean(field("max") || capacityServerError) || undefined}
                className="h-11"
              />
            </FormField>
          </div>

          <SaveBar
            inline
            dirty={dirty}
            changed={changed}
            pending={pending}
            problems={submitted ? problems : 0}
            label={t(table ? "save" : "create")}
            onDiscard={table ? discard : undefined}
          />
        </form>
      )}

      {table?.isActive && (
        <>
          {!table.placed && (
            <div className="space-y-2 rounded-lg bg-muted p-3">
              <p className="text-sm">{t("unplacedNote")}</p>
              <Button
                variant="outline"
                className="h-11"
                disabled={pending}
                onClick={() =>
                  run(
                    () => actions.placeTable(table.id),
                    () => toast.success(t("placed", { code: table.code })),
                  )
                }
              >
                <LayoutGrid aria-hidden />
                {t("placeOnPlan")}
              </Button>
            </div>
          )}

          <section aria-labelledby={`${uid}-qr`} className="space-y-3 border-t pt-4">
            <h3 id={`${uid}-qr`} className="text-sm font-semibold">
              {t("qrTitle")}
            </h3>
            <QrBlock
              url={guestBase + tableGuestPath(table.qrToken)}
              code={table.code}
              printHref={printHref(table.id)}
              regenerating={pending}
              onRegenerate={() =>
                run(
                  () => actions.regenerateQr(table.id),
                  () => toast.success(t("regenerated", { code: table.code })),
                )
              }
            />
          </section>

          <section className="space-y-2 border-t pt-4">
            {confirmArchive ? (
              <div role="alert" className="space-y-2 rounded-lg bg-destructive/5 p-3">
                <p className="text-sm">{t("archiveWarning", { code: table.code })}</p>
                <div className="flex gap-2">
                  <Button variant="ghost" className="h-11" onClick={() => setConfirmArchive(false)}>
                    {t("cancel")}
                  </Button>
                  <Button
                    variant="destructive"
                    className="h-11"
                    disabled={pending}
                    onClick={() => {
                      setConfirmArchive(false);
                      run(
                        () => actions.setActive(table.id, false),
                        () => {
                          toast.success(t("archived", { code: table.code }));
                          onClose();
                        },
                      );
                    }}
                  >
                    {t("archive")}
                  </Button>
                </div>
              </div>
            ) : (
              <Button variant="ghost" className="h-11 text-destructive hover:text-destructive" onClick={() => setConfirmArchive(true)}>
                {t("archive")}
              </Button>
            )}
          </section>
        </>
      )}
    </aside>
  );
}
