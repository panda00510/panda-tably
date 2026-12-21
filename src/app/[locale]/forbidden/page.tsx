import { forbidden } from "next/navigation";

// proxy 判定越权时把请求改写到这里。Next 会丢掉 rewrite 时指定的状态码，状态码只取决于改写目标，
// 所以这页直接调用 forbidden()：构建时预渲染成 403 页面（界面见 ../forbidden.tsx），请求拿到的是真实的 HTTP 403。
export default function ForbiddenPage() {
  forbidden();
}
