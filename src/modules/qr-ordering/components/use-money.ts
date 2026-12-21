import { useFormatter } from "next-intl";

/** 分 → "$6.80"（全站统一的价格格式，见 i18n/formats.ts）。 */
export function useMoney() {
  const format = useFormatter();
  return (cents: number) => format.number(cents / 100, "price");
}
