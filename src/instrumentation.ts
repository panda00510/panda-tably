// Next 服务启动时执行一次：环境变量有误就让进程起不来，错误信息列出所有有问题的变量名。
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { getEnv } = await import("@/lib/env");
  getEnv();
}
