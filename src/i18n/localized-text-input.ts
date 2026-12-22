import { z } from "zod";
import { routing, type Locale } from "./routing";
import { textInput } from "@/lib/input";

// 单独成文件：只在服务端校验用，避免把 zod 带进只需要 localize() 的客户端组件。

/** 后台录入的多语言文字：只收已支持的语种，空字符串视为「没填」并去掉（显示时回落到默认语种）。 */
export const localizedTextInput = (max = 200) =>
  z
    .partialRecord(z.enum(routing.locales), textInput().trim().max(max))
    .transform((t) => Object.fromEntries(Object.entries(t).filter(([, v]) => v)) as Partial<Record<Locale, string>>);

/** 同上，但至少要有一个语种有内容（名称类字段）。 */
export const requiredLocalizedTextInput = (max = 200) =>
  localizedTextInput(max).refine((t) => Object.keys(t).length > 0, "Needs at least one language");
