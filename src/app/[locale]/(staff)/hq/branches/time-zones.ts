/** 时区下拉的选项。由服务端算好传给表单；当前值不在列表里（如旧数据里的 "UTC"）时补在最前面。 */
export function timeZoneOptions(current: string) {
  const all = Intl.supportedValuesOf("timeZone");
  return all.includes(current) ? all : [current, ...all];
}

/** 品牌启用的语种，默认语种排第一（表单里第一个名称框是必填的那个）。 */
export function orderedLocales<L extends string>(settings: { defaultLocale: L; supportedLocales: L[] }) {
  return [settings.defaultLocale, ...settings.supportedLocales.filter((l) => l !== settings.defaultLocale)];
}
