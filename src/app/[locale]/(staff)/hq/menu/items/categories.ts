import { localize } from "@/i18n/localized-text";
import type { Locale } from "@/i18n/routing";
import type { MenuCategory } from "@/modules/hq-menu";

/** 编辑器里的分类下拉：在服务端按界面语种取好名字，客户端只拿字符串。 */
export const categoryOptions = (categories: MenuCategory[], locale: Locale) =>
  categories.map((c) => ({ id: c.id, name: localize(c.name, locale) || `#${c.id}` }));
