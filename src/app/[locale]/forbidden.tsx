import { ForbiddenNotice } from "@/modules/auth/components";

// 页面或 server action 里调用 forbidden()（数据访问层的第二道检查）时渲染这里。
// 注意：页面开始流式输出后状态码已是 200，真实的 403 由 proxy 在渲染前给出。
export default function Forbidden() {
  return <ForbiddenNotice />;
}
