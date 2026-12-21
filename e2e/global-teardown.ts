import { rmSync } from "node:fs";
import { AUTH_DIR } from "./env";

// 登录态文件（会话 cookie）用完即删；e2e 库留着，方便失败后排查，下次 setup 会重建。
export default function globalTeardown() {
  rmSync(AUTH_DIR, { recursive: true, force: true });
}
