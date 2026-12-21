import { routing, type Locale } from "@/i18n/routing";

/** 每个模板需要的参数。入队时按它做类型检查；新增模板在这里加一项，再在 TEMPLATES 里补齐每个语种。 */
export type TemplateParams = {
  reservation_confirmed: {
    guestName: string;
    branchName: string;
    /** 预订开始的 ISO 时间，渲染时按 timeZone 转成门店本地时间。 */
    startAt: string;
    timeZone: string;
    partySize: number;
    /** 对外的预订编号（D19）：确认页 /book/r/<code>。 */
    publicCode: string;
    /** 确认页完整地址（后端配了 APP_URL 才有）；有就附在消息末尾。 */
    confirmUrl?: string;
  };
  /** 员工改了预订时间：发新时间。 */
  reservation_rescheduled: {
    guestName: string;
    branchName: string;
    startAt: string;
    timeZone: string;
    partySize: number;
    /** 确认页完整地址（配了 APP_URL 才有）：客人点开能看到新时间。 */
    confirmUrl?: string;
  };
  /** 门店取消了预订：startAt 是原定时间。 */
  reservation_cancelled: {
    guestName: string;
    branchName: string;
    startAt: string;
    timeZone: string;
  };
};
export type TemplateName = keyof TemplateParams;
export const TEMPLATE_NAMES = ["reservation_confirmed", "reservation_rescheduled", "reservation_cancelled"] as const satisfies readonly TemplateName[];

function when(startAt: string, timeZone: string, locale: Locale): string {
  return new Intl.DateTimeFormat(locale === "zh" ? "zh-CN" : "en-SG", {
    timeZone,
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(startAt));
}

// Record<Locale, …>：routing 里新增语种后，这里不补齐就过不了类型检查，不会悄悄回落成别的语言。
const TEMPLATES: { [T in TemplateName]: Record<Locale, (p: TemplateParams[T]) => string> } = {
  reservation_confirmed: {
    en: (p) =>
      `Hi ${p.guestName}, your table for ${p.partySize} at ${p.branchName} is confirmed for ${when(p.startAt, p.timeZone, "en")}. See you then!${p.confirmUrl ? ` Your booking: ${p.confirmUrl}` : ""}`,
    zh: (p) =>
      `${p.guestName}您好，您在${p.branchName}的订座已确认：${when(p.startAt, p.timeZone, "zh")}，${p.partySize}位。期待您的光临！${p.confirmUrl ? `订座详情：${p.confirmUrl}` : ""}`,
  },
  reservation_rescheduled: {
    en: (p) =>
      `Hi ${p.guestName}, your booking at ${p.branchName} has been moved to ${when(p.startAt, p.timeZone, "en")} for ${p.partySize}. Please reply if that doesn't work for you.${p.confirmUrl ? ` Your booking: ${p.confirmUrl}` : ""}`,
    zh: (p) =>
      `${p.guestName}您好，您在${p.branchName}的订座已改到${when(p.startAt, p.timeZone, "zh")}，${p.partySize}位。如果这个时间不方便，请回复我们。${p.confirmUrl ? `订座详情：${p.confirmUrl}` : ""}`,
  },
  reservation_cancelled: {
    en: (p) =>
      `Hi ${p.guestName}, your booking at ${p.branchName} on ${when(p.startAt, p.timeZone, "en")} has been cancelled. We hope to see you another time.`,
    zh: (p) => `${p.guestName}您好，您在${p.branchName}、${when(p.startAt, p.timeZone, "zh")}的订座已取消。期待下次光临。`,
  },
};

const isLocale = (l: string): l is Locale => (routing.locales as readonly string[]).includes(l);

/** 按预订语种渲染；库里存着已下线的语种时回落到默认语种，而不是发不出去。 */
export function renderMessage<T extends TemplateName>(template: T, locale: string, params: TemplateParams[T]): string {
  return TEMPLATES[template][isLocale(locale) ? locale : routing.defaultLocale](params);
}

// WhatsApp 模板消息的正文变量（{{1}} {{2}} …）：顺序就是 Meta 后台模板里占位符的顺序，改这里 = 要重新提交模板。
// README「怎么申请 WhatsApp 模板」里的参数表与此一一对应。
const BODY_PARAMS: { [T in TemplateName]: (p: TemplateParams[T], locale: Locale) => (string | number | undefined)[] } = {
  reservation_confirmed: (p, l) => [p.guestName, p.branchName, when(p.startAt, p.timeZone, l), p.partySize, p.confirmUrl],
  reservation_rescheduled: (p, l) => [p.guestName, p.branchName, when(p.startAt, p.timeZone, l), p.partySize, p.confirmUrl],
  reservation_cancelled: (p, l) => [p.guestName, p.branchName, when(p.startAt, p.timeZone, l)],
};

/**
 * 模板消息的正文变量，按占位符顺序。Meta 的限制：变量不能为空、不能含换行 / 制表符 / 连续 4 个以上空格，所以统一压成单个空格；
 * 值被清空（如姓名全是空白）用 "-" 占位。缺订座链接（入队时 APP_URL 没设置）返回 ""：日志适配器不在乎，
 * Cloud API 适配器看到 "" 直接判永久失败（dead），而不是让 Meta 回 132000 白白重试。
 */
export function templateBodyParams<T extends TemplateName>(template: T, locale: string, params: TemplateParams[T]): string[] {
  return BODY_PARAMS[template](params, isLocale(locale) ? locale : routing.defaultLocale).map((v) =>
    v === undefined ? "" : String(v).replace(/\s+/g, " ").trim().slice(0, 1024) || "-",
  );
}
