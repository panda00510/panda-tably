import { notFound } from "next/navigation";

// 没有任何路由匹配的地址：交给 [locale]/not-found.tsx 渲染（否则会落到 Next 自带的英文 404）。
export default function UnknownPath() {
  notFound();
}
