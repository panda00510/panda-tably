"use client";

import { GuestErrorView } from "@/components/error-view";

// 食客页出错时的兜底：页头保留，内容区显示可重试的提示。
export default function GuestError({ error, retry }: { error: unknown; retry: () => void }) {
  return <GuestErrorView error={error} retry={retry} />;
}
