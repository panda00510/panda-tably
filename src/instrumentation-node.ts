// 环境变量有误就让进程起不来，错误信息列出所有有问题的变量名。
import { getEnv } from "@/lib/env";

try {
  getEnv();
} catch (e) {
  // 只抛错的话 Next 生产服务仍会继续监听、每个请求都 500（部署演练时发现）：直接退出，让部署和容器状态看得出起不来。
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
}
