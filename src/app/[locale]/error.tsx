"use client";

import { GuestErrorView } from "@/components/error-view";

// 最外层兜底：首页、登录页，以及各分区自己的 error.tsx 接不住的外壳（如后台侧栏查会话）出错时（多半是数据库忙或连不上），
// 给一句话和重试按钮，而不是框架默认的白页。
export default function LocaleError({ error, retry }: { error: unknown; retry: () => void }) {
  return <GuestErrorView error={error} retry={retry} />;
}
