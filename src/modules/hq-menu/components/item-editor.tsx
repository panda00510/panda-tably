"use client";

import { Check, Plus, Trash2, X } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useId, useMemo, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { FormField, FormSection } from "@/components/form-section";
import { SaveBar } from "@/components/save-bar";
import { focusFirstInvalid } from "@/components/unsaved";
import { ImageField } from "@/modules/media/components";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Link, useRouter } from "@/i18n/navigation";
import { languageName, type LocalizedText } from "@/i18n/localized-text";
import type { Locale } from "@/i18n/routing";
import { centsToInput, CURRENCY, parsePriceInput } from "@/lib/money";
import { cn } from "@/lib/utils";
import type { ItemSaveResult, MenuActionResult } from "../form-errors";
import type { OptionGroup } from "../options";
import { DISH_PHOTO_ASPECT } from "../photo";
import {
  allergenConflicts,
  ALLERGENS,
  DIET_TAGS,
  normaliseDietTags,
  SPICE_LEVELS,
  type Allergen,
  type DietTag,
  type DishTags,
  type SpiceLevel,
} from "../tags";
import { itemTexts, missingCount } from "../translations";

export type ItemEditorInitial = {
  categoryId: number | null;
  name: LocalizedText;
  description: LocalizedText;
  priceCents: number | null;
  imageUrl: string | null;
  optionGroups: OptionGroup[];
} & DishTags;

/** 提交给 server action 的数据（价格已换成「分」）。服务端会再完整校验一遍。 */
export type ItemPayload = {
  categoryId: number;
  name: LocalizedText;
  description: LocalizedText;
  priceCents: number;
  imageUrl: string;
  spiceLevel: SpiceLevel | null;
  tags: DietTag[];
  allergens: Allergen[];
  optionGroups: {
    id?: string;
    name: LocalizedText;
    minSelect: number;
    maxSelect: number;
    options: { id?: string; name: LocalizedText; priceDeltaCents: number }[];
  }[];
};

type DraftOption = { key: string; id?: string; name: LocalizedText; price: string };
type DraftGroup = { key: string; id?: string; name: LocalizedText; minSelect: number; maxSelect: number; options: DraftOption[] };

type Props = {
  mode: "create" | "edit";
  initial: ItemEditorInitial;
  categories: { id: number; name: string }[];
  locales: Locale[]; // 默认语种在前
  save: (payload: ItemPayload) => Promise<ItemSaveResult>;
};

let seq = 0;
const newKey = () => `k${++seq}`;
const emptyOption = (): DraftOption => ({ key: newKey(), name: {}, price: "0" });

const currencySymbol = (ui: string) =>
  new Intl.NumberFormat(ui, { style: "currency", currency: CURRENCY, currencyDisplay: "narrowSymbol" }).formatToParts(0).find((p) => p.type === "currency")
    ?.value ?? CURRENCY;

/**
 * 菜品编辑器（总部新建 / 编辑）。
 * 文字字段（名称、描述、选项组名、选项名）按页签切换语种编辑，页签上显示该语种还缺几处翻译。
 *
 * 保存成功后整个表单重新挂载：Next 会把离开的页面连同状态留在后台，
 * 不重置的话，再进「新建菜品」会看到上一道菜的草稿，再进编辑页会看到旧的报错。
 */
export function ItemEditor(props: Props) {
  const [version, setVersion] = useState(0);
  return <ItemEditorForm key={version} {...props} remount={() => setVersion((v) => v + 1)} />;
}

function ItemEditorForm({ mode, initial, categories, locales, save, remount }: Props & { remount: () => void }) {
  const t = useTranslations("ItemEditor");
  const ui = useLocale();
  const router = useRouter();
  const uid = useId();
  const [lang, setLang] = useState<Locale>(locales[0]!);
  const [categoryId, setCategoryId] = useState(initial.categoryId ? String(initial.categoryId) : "");
  const [name, setName] = useState(initial.name);
  const [description, setDescription] = useState(initial.description);
  const [price, setPrice] = useState(initial.priceCents === null ? "" : centsToInput(initial.priceCents));
  const [imageUrl, setImageUrl] = useState(initial.imageUrl ?? "");
  const [groups, setGroups] = useState<DraftGroup[]>(() =>
    initial.optionGroups.map((g) => ({
      ...g,
      key: newKey(),
      options: g.options.map((o) => ({ key: newKey(), id: o.id, name: o.name, price: centsToInput(o.priceDeltaCents) })),
    })),
  );
  const [spiceLevel, setSpiceLevel] = useState(initial.spiceLevel);
  const [tags, setTags] = useState(initial.tags);
  const [allergens, setAllergens] = useState(initial.allergens);
  const [photoPending, setPhotoPending] = useState(false);
  const [errors, setErrors] = useState<Set<string>>(new Set());
  const [pending, startTransition] = useTransition();
  const form = useRef<HTMLFormElement>(null);

  // 比较用的内容快照，只认「存下去会不会不一样」：React 用的 key 不算；某语种打了字又删光（""）等于没填；
  // 过敏原和标签取消再勾回来只是顺序变了。
  const content = JSON.stringify(
    [categoryId, price, imageUrl, spiceLevel, [...tags].sort(), [...allergens].sort(), name, description, groups],
    (k, v: unknown) => (k === "key" || v === "" ? undefined : v),
  );
  const [initialContent] = useState(content);
  const changed = photoPending || content !== initialContent;

  // 浏览器端和服务端的错误都走这里：等标红渲染出来，跳到第一处。
  useEffect(() => {
    if (errors.size > 0) focusFirstInvalid(form.current);
  }, [errors]);
  const fail = (paths: string[]) => {
    setErrors(new Set(paths));
    toast.error(t("errors.fix"));
  };

  const texts = useMemo(() => itemTexts({ name, description, optionGroups: groups }), [name, description, groups]);
  const err = (path: string) => errors.has(path);
  const symbol = currencySymbol(ui);
  const tTags = useTranslations("DishTags");
  const conflicts = allergenConflicts(tags, allergens);

  const toggleTag = (tag: DietTag) =>
    setTags((current) => {
      if (!current.includes(tag)) return normaliseDietTags([...current, tag]);
      // 取消「素食」时「纯素」也一起取消，否则纯素会把素食又勾回来。
      return current.filter((x) => x !== tag && !(tag === "vegetarian" && x === "vegan"));
    });

  const updateGroup = (gi: number, patch: Partial<DraftGroup>) =>
    setGroups((gs) => gs.map((g, i) => (i === gi ? { ...g, ...patch } : g)));
  const updateOption = (gi: number, oi: number, patch: Partial<DraftOption>) =>
    setGroups((gs) =>
      gs.map((g, i) => (i === gi ? { ...g, options: g.options.map((o, j) => (j === oi ? { ...o, ...patch } : o)) } : g)),
    );

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    // 选了照片还没上传就保存，照片会悄悄丢掉，所以先拦住。
    if (photoPending) {
      document.getElementById(`${uid}-photo`)?.scrollIntoView({ block: "center" });
      return void toast.error(t("errors.photoPending"));
    }
    // 价格先在浏览器里换成「分」；格式不对的直接标红，不发请求。
    const clientErrors: string[] = [];
    const priceCents = parsePriceInput(price);
    if (priceCents === null) clientErrors.push("priceCents");
    if (!categoryId) clientErrors.push("categoryId");
    if (conflicts.length > 0) clientErrors.push("allergens");
    const optionGroups = groups.map((g, gi) => ({
      id: g.id,
      name: g.name,
      minSelect: g.minSelect,
      maxSelect: g.maxSelect,
      options: g.options.map((o, oi) => {
        const cents = parsePriceInput(o.price);
        if (cents === null) clientErrors.push(`optionGroups.${gi}.options.${oi}.priceDeltaCents`);
        return { id: o.id, name: o.name, priceDeltaCents: cents ?? 0 };
      }),
    }));
    if (clientErrors.length > 0) return fail(clientErrors);

    startTransition(async () => {
      const result = await save({
        categoryId: Number(categoryId),
        name,
        description,
        priceCents: priceCents!,
        imageUrl: imageUrl.trim(),
        spiceLevel,
        tags,
        allergens,
        optionGroups,
      }).catch(() => null);
      if (!result) return void toast.error(t("errors.generic")); // 断网等：保留填写内容，提示重试
      if (result.ok) {
        toast.success(mode === "create" ? t("created") : t("saved"));
        remount(); // 重新挂载后「有改动」清零，跳走时不会弹提醒
        router.push("/hq/menu");
        return;
      }
      fail(result.errors);
    });
  };

  return (
    <form ref={form} onSubmit={submit} data-settings-form className="space-y-8" noValidate>
      {/* 语种页签：只切换文字字段的语种，价格、图片、选项结构各语种共用。 */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div role="tablist" aria-label={t("languageTabs")} className="inline-flex rounded-lg bg-muted p-1">
          {locales.map((l) => {
            const missing = missingCount(texts, l);
            return (
              <button
                key={l}
                type="button"
                role="tab"
                aria-selected={lang === l}
                onClick={() => setLang(l)}
                className={cn(
                  "inline-flex h-8 items-center gap-2 rounded-md px-3 text-sm font-medium transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
                  lang === l ? "bg-background text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {languageName(l, ui)}
                {missing > 0 && (
                  <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-status-dining-soft px-1.5 text-xs text-status-dining-foreground">
                    <span className="sr-only">{t("missingCount", { count: missing })}</span>
                    <span aria-hidden>{missing}</span>
                  </span>
                )}
              </button>
            );
          })}
        </div>
        <p className="text-sm text-muted-foreground">
          {lang === locales[0] ? t("defaultLanguageHint") : t("otherLanguageHint", { language: languageName(locales[0]!, ui) })}
        </p>
      </div>

      <FormSection title={t("basics")} description={t("basicsHint")}>
        <FormField
          id={`${uid}-category`}
          label={t("category")}
          error={err("categoryId") && t("errors.category")}
          className="max-w-xs"
        >
          <select
            id={`${uid}-category`}
            value={categoryId}
            onChange={(e) => setCategoryId(e.target.value)}
            aria-invalid={err("categoryId") || undefined}
            className="h-10 w-full rounded-lg border border-input bg-background px-3 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive"
          >
            <option value="" disabled>
              {t("chooseCategory")}
            </option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </FormField>
        <FormField
          id={`${uid}-name`}
          label={t("nameIn", { language: languageName(lang, ui) })}
          hint={t("nameHint")}
          error={err("name") && t("errors.name")}
        >
          <Input
            id={`${uid}-name`}
            lang={lang}
            value={name[lang] ?? ""}
            onChange={(e) => setName({ ...name, [lang]: e.target.value })}
            placeholder={lang === locales[0] ? undefined : name[locales[0]!]}
            maxLength={120}
            aria-invalid={err("name") || undefined}
            className="h-10"
          />
        </FormField>
        <FormField
          id={`${uid}-description`}
          label={t("descriptionIn", { language: languageName(lang, ui) })}
          hint={t("descriptionHint")}
          error={err("description") && t("errors.description")}
        >
          <textarea
            id={`${uid}-description`}
            lang={lang}
            rows={3}
            maxLength={500}
            value={description[lang] ?? ""}
            onChange={(e) => setDescription({ ...description, [lang]: e.target.value })}
            placeholder={lang === locales[0] ? undefined : description[locales[0]!]}
            aria-invalid={err("description") || undefined}
            className="w-full resize-y rounded-lg border border-input bg-background px-3 py-2 text-sm shadow-xs outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive"
          />
        </FormField>
      </FormSection>

      <FormSection title={t("priceAndPhoto")} description={t("priceAndPhotoHint")}>
        <FormField id={`${uid}-price`} label={t("price")} error={err("priceCents") && t("errors.price")} className="max-w-48">
          <MoneyInput
            id={`${uid}-price`}
            symbol={symbol}
            value={price}
            onChange={setPrice}
            invalid={err("priceCents")}
            placeholder="0.00"
          />
        </FormField>
        <div id={`${uid}-photo`} data-invalid={err("imageUrl") || undefined} tabIndex={-1} className="space-y-1.5 outline-none">
          <p className="text-sm font-medium">{t("photo")}</p>
          <ImageField
            value={imageUrl || null}
            onChange={(url) => setImageUrl(url ?? "")}
            onPendingChange={setPhotoPending}
            aspect={DISH_PHOTO_ASPECT}
            uploadUrl="/api/media"
            error={err("imageUrl") && t("errors.imageUrl")}
          />
        </div>
      </FormSection>

      <FormSection title={t("tags")} description={t("tagsHint")}>
        <fieldset className="space-y-2">
          <legend className="mb-2 text-sm font-medium">{t("spice")}</legend>
          <div className="flex flex-wrap gap-2">
            {[null, ...SPICE_LEVELS].map((level) => (
              <label key={String(level)} className={cn(chip, "cursor-pointer", spiceLevel === level ? chipOn : chipOff)}>
                <input
                  type="radio"
                  name={`${uid}-spice`}
                  checked={spiceLevel === level}
                  onChange={() => setSpiceLevel(level)}
                  className="sr-only"
                />
                {level === null ? t("notStated") : tTags(`spice.${level}`)}
              </label>
            ))}
          </div>
        </fieldset>
        <div role="group" aria-labelledby={`${uid}-diet`} className="space-y-2">
          <p id={`${uid}-diet`} className="text-sm font-medium">
            {t("diet")}
          </p>
          <div className="flex flex-wrap gap-2">
            {DIET_TAGS.map((tag) => (
              <ToggleChip key={tag} on={tags.includes(tag)} onClick={() => toggleTag(tag)}>
                {tTags(`diet.${tag}`)}
              </ToggleChip>
            ))}
          </div>
        </div>
        <div role="group" aria-labelledby={`${uid}-allergens`} data-invalid={err("allergens") || undefined} tabIndex={-1} className="space-y-2 outline-none">
          <p id={`${uid}-allergens`} className="text-sm font-medium">
            {t("allergens")}
          </p>
          <div className="flex flex-wrap gap-2">
            {ALLERGENS.map((a) => (
              <ToggleChip
                key={a}
                className="capitalize"
                on={allergens.includes(a)}
                onClick={() => setAllergens((list) => (list.includes(a) ? list.filter((x) => x !== a) : [...list, a]))}
              >
                {tTags(`allergen.${a}`)}
              </ToggleChip>
            ))}
          </div>
          {conflicts.length > 0 || err("allergens") ? (
            <p role="alert" className="text-sm text-destructive">
              {t("errors.allergens")}
            </p>
          ) : (
            <p className="text-sm text-muted-foreground">{t("allergensHint")}</p>
          )}
        </div>
      </FormSection>

      <FormSection title={t("options")} description={t("optionsHint")}>
        {groups.length === 0 && <p className="text-sm text-muted-foreground">{t("noOptions")}</p>}
        {groups.map((g, gi) => (
          <fieldset key={g.key} className="space-y-4 rounded-lg border p-3 sm:p-4">
            <legend className="sr-only">{g.name[lang] || t("groupFallback", { n: gi + 1 })}</legend>
            <div className="flex items-start gap-2">
              <FormField
                id={`${uid}-g${g.key}`}
                label={t("groupNameIn", { language: languageName(lang, ui) })}
                error={err(`optionGroups.${gi}.name`) && t("errors.groupName")}
                className="min-w-0 flex-1"
              >
                <Input
                  id={`${uid}-g${g.key}`}
                  lang={lang}
                  value={g.name[lang] ?? ""}
                  onChange={(e) => updateGroup(gi, { name: { ...g.name, [lang]: e.target.value } })}
                  placeholder={lang === locales[0] ? t("groupPlaceholder") : g.name[locales[0]!]}
                  maxLength={60}
                  aria-invalid={err(`optionGroups.${gi}.name`) || undefined}
                  className="h-10"
                />
              </FormField>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="mt-6 size-10 shrink-0 text-muted-foreground"
                aria-label={t("removeGroup")}
                title={t("removeGroup")}
                onClick={() => setGroups((gs) => gs.filter((_, i) => i !== gi))}
              >
                <Trash2 />
              </Button>
            </div>

            <div className="flex flex-wrap items-end gap-3">
              <PickCount
                id={`${uid}-min${g.key}`}
                label={t("minSelect")}
                value={g.minSelect}
                min={0}
                onChange={(minSelect) => updateGroup(gi, { minSelect })}
                invalid={err(`optionGroups.${gi}.minSelect`)}
              />
              <PickCount
                id={`${uid}-max${g.key}`}
                label={t("maxSelect")}
                value={g.maxSelect}
                min={1}
                onChange={(maxSelect) => updateGroup(gi, { maxSelect })}
                invalid={err(`optionGroups.${gi}.maxSelect`)}
              />
              {/* 至少 > 至多时规则自相矛盾，不显示说明，只显示下面的错误 */}
              <p className="pb-2 text-sm text-muted-foreground">
                {g.minSelect > g.maxSelect
                  ? null
                  : g.minSelect === 0
                  ? t("ruleOptional", { max: g.maxSelect })
                  : g.minSelect === g.maxSelect
                    ? t("ruleExact", { count: g.minSelect })
                    : t("ruleRange", { min: g.minSelect, max: g.maxSelect })}
              </p>
            </div>
            {err(`optionGroups.${gi}.minSelect`) && <p className="text-sm text-destructive">{t("errors.minSelect")}</p>}
            {err(`optionGroups.${gi}.maxSelect`) && <p className="text-sm text-destructive">{t("errors.maxSelect")}</p>}

            <div className="space-y-2">
              <div className="grid grid-cols-[1fr_6.5rem_2.5rem] gap-2 text-sm font-medium">
                <span>{t("optionNameIn", { language: languageName(lang, ui) })}</span>
                <span>{t("extraCharge")}</span>
              </div>
              {g.options.map((o, oi) => {
                const path = `optionGroups.${gi}.options.${oi}`;
                return (
                  <div key={o.key} className="space-y-1">
                    <div className="grid grid-cols-[1fr_6.5rem_2.5rem] items-center gap-2">
                      <Input
                        lang={lang}
                        aria-label={t("optionNameIn", { language: languageName(lang, ui) })}
                        value={o.name[lang] ?? ""}
                        onChange={(e) => updateOption(gi, oi, { name: { ...o.name, [lang]: e.target.value } })}
                        placeholder={lang === locales[0] ? undefined : o.name[locales[0]!]}
                        maxLength={60}
                        aria-invalid={err(`${path}.name`) || undefined}
                        className="h-10 min-w-0"
                      />
                      <MoneyInput
                        symbol={`+${symbol}`}
                        aria-label={t("extraCharge")}
                        value={o.price}
                        onChange={(price) => updateOption(gi, oi, { price })}
                        invalid={err(`${path}.priceDeltaCents`)}
                      />
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="size-10 text-muted-foreground"
                        aria-label={t("removeOption")}
                        title={t("removeOption")}
                        disabled={g.options.length === 1}
                        onClick={() => updateGroup(gi, { options: g.options.filter((_, j) => j !== oi) })}
                      >
                        <X />
                      </Button>
                    </div>
                    {err(`${path}.name`) && <p className="text-sm text-destructive">{t("errors.optionName")}</p>}
                    {err(`${path}.priceDeltaCents`) && <p className="text-sm text-destructive">{t("errors.optionPrice")}</p>}
                  </div>
                );
              })}
              {err(`optionGroups.${gi}.options`) && (
                <p data-invalid="true" tabIndex={-1} className="text-sm text-destructive outline-none">
                  {t("errors.noOptions")}
                </p>
              )}
              <Button
                type="button"
                variant="ghost"
                className="h-9"
                disabled={g.options.length >= 30}
                onClick={() => updateGroup(gi, { options: [...g.options, emptyOption()] })}
              >
                <Plus aria-hidden />
                {t("addOption")}
              </Button>
            </div>
          </fieldset>
        ))}
        <Button
          type="button"
          variant="outline"
          className="h-9"
          disabled={groups.length >= 10}
          onClick={() =>
            setGroups((gs) => [...gs, { key: newKey(), name: {}, minSelect: 1, maxSelect: 1, options: [emptyOption(), emptyOption()] }])
          }
        >
          <Plus aria-hidden />
          {t("addGroup")}
        </Button>
      </FormSection>

      {/* 新建时没改也能点（点了才提示缺什么）；编辑时有改动才能保存、撤销。 */}
      <SaveBar
        dirty={mode === "create" || changed}
        changed={changed}
        pending={pending}
        label={mode === "create" ? t("create") : t("save")}
        onDiscard={mode === "edit" ? remount : undefined}
        cancel={
          <Button variant="ghost" nativeButton={false} render={<Link href="/hq/menu" />} className="h-10">
            {t("cancel")}
          </Button>
        }
      />
    </form>
  );
}

const chip =
  "inline-flex min-h-10 items-center gap-1.5 rounded-lg border px-3 text-sm font-medium transition-colors motion-reduce:transition-none has-focus-visible:ring-3 has-focus-visible:ring-ring/50 outline-none focus-visible:ring-3 focus-visible:ring-ring/50";
const chipOn = "border-primary bg-brand-soft text-brand";
const chipOff = "border-input bg-background text-muted-foreground hover:text-foreground";

function ToggleChip({ on, onClick, className, children }: { on: boolean; onClick: () => void; className?: string; children: React.ReactNode }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick} className={cn(chip, on ? chipOn : chipOff, className)}>
      {on && <Check aria-hidden className="size-3.5" />}
      {children}
    </button>
  );
}

function MoneyInput({
  symbol,
  value,
  onChange,
  invalid,
  ...rest
}: { symbol: string; value: string; onChange: (v: string) => void; invalid: boolean } & Omit<
  React.ComponentProps<"input">,
  "value" | "onChange"
>) {
  return (
    <div className="relative">
      <span aria-hidden className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-sm text-muted-foreground">
        {symbol}
      </span>
      <Input
        {...rest}
        inputMode="decimal"
        autoComplete="off"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={invalid || undefined}
        style={{ paddingLeft: `calc(${symbol.length}ch + 1rem)` }}
        className="h-10 text-right tabular-nums"
      />
    </div>
  );
}

function PickCount({
  id,
  label,
  value,
  min,
  onChange,
  invalid,
}: {
  id: string;
  label: string;
  value: number;
  min: number;
  onChange: (v: number) => void;
  invalid: boolean;
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        type="number"
        inputMode="numeric"
        min={min}
        max={20}
        value={value}
        onChange={(e) => onChange(Math.max(min, Math.min(20, Math.trunc(Number(e.target.value) || 0))))}
        aria-invalid={invalid || undefined}
        className="h-10 w-20 tabular-nums"
      />
    </div>
  );
}

/** 归档 / 恢复菜品。归档要再点一次确认：所有分店会立刻看不到这道菜。 */
export function ItemArchiveToggle({
  isActive,
  action,
}: {
  isActive: boolean;
  action: (isActive: boolean) => Promise<MenuActionResult>;
}) {
  const t = useTranslations("ItemEditor");
  const [confirming, setConfirming] = useState(false);
  const [pending, startTransition] = useTransition();

  const apply = (next: boolean) =>
    startTransition(async () => {
      const result = await action(next).catch(() => null);
      if (!result?.ok) return void toast.error(t("errors.generic"));
      toast.success(next ? t("restored") : t("archivedToast"));
      setConfirming(false);
    });

  return (
    <FormSection title={t("status")} description={t("statusHint")}>
      <div className="flex flex-wrap items-center gap-3">
        <p className="flex-1 text-sm">{isActive ? t("statusActive") : t("statusArchived")}</p>
        {!isActive ? (
          <Button variant="outline" className="h-9" disabled={pending} onClick={() => apply(true)}>
            {t("restore")}
          </Button>
        ) : confirming ? (
          <>
            <Button variant="ghost" className="h-9" onClick={() => setConfirming(false)}>
              {t("cancel")}
            </Button>
            <Button variant="destructive" className="h-9" disabled={pending} onClick={() => apply(false)}>
              {t("confirmArchive")}
            </Button>
          </>
        ) : (
          <Button variant="outline" className="h-9" onClick={() => setConfirming(true)}>
            {t("archive")}
          </Button>
        )}
      </div>
    </FormSection>
  );
}
