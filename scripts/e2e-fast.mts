// pnpm e2e:fast：构建一次，再把全部端到端用例分成 3 份同时跑（各用各的端口和数据库，见 e2e/env.ts 的 E2E_SLOT）。
// 用例和 pnpm e2e 完全一样，只是更快。任何一份失败，整体就失败。
import { spawn } from "node:child_process";

const SHARDS = 3;
const run = (args: string[], env: Record<string, string> = {}, prefix = "") =>
  new Promise<number>((resolve) => {
    const child = spawn("pnpm", args, { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"], shell: process.platform === "win32" });
    for (const stream of [child.stdout, child.stderr]) {
      let rest = "";
      stream.setEncoding("utf8");
      stream.on("data", (chunk: string) => {
        const lines = (rest + chunk).split("\n");
        rest = lines.pop()!;
        for (const line of lines) console.log(prefix + line);
      });
      stream.on("end", () => rest && console.log(prefix + rest));
    }
    child.on("close", (code) => resolve(code ?? 1));
  });

if (!process.env.E2E_SKIP_BUILD && (await run(["build"])) !== 0) process.exit(1);
const codes = await Promise.all(
  Array.from({ length: SHARDS }, (_, i) => run(["exec", "playwright", "test", `--shard=${i + 1}/${SHARDS}`], { E2E_SLOT: String(i + 1), E2E_SKIP_BUILD: "1" }, `[${i + 1}/${SHARDS}] `)),
);
codes.forEach((code, i) => console.log(`分片 ${i + 1}/${SHARDS}：${code === 0 ? "通过" : "失败"}`));
process.exit(codes.some(Boolean) ? 1 : 0);
