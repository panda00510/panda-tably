"use client";

import { IntlProvider, useLocale } from "next-intl";
import type { ReactNode } from "react";

/**
 * 里面的钟点按这家门店的时区显示（全站默认是 Asia/Singapore）。文案和格式照用外层的。
 * 某家门店的页面里要显示钟点，就包上它，不用每个调用处传 timeZone。
 */
export function BranchTimeZone({ timeZone, children }: { timeZone: string; children: ReactNode }) {
  return (
    <IntlProvider locale={useLocale()} timeZone={timeZone}>
      {children}
    </IntlProvider>
  );
}
