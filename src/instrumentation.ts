// Next 服务启动时执行一次。只有 Node 运行时要做事；Node 专用的代码放在单独文件里，Edge 版本的打包不会碰到它。
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") await import("./instrumentation-node");
}
