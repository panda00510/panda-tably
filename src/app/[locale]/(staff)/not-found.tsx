import { NotFoundView } from "@/components/not-found-view";

// 后台里的 404（门店编号不存在等）：侧栏照常显示。
export default function StaffNotFound() {
  return <NotFoundView variant="staff" />;
}
