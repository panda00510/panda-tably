import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { request } from "node:http";
import { createServer } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test as base } from "@playwright/test";
import { E2E_PORT } from "./env";

// 真机用例走 https：生产构建的会话 cookie 带 Secure，WebKit 在 http://localhost 上不收（Chromium 会收）。
// cookie 的设置一点不动，只在测试里给应用前面套一层 TLS：证书运行时现签（openssl），只活到这个 worker 结束。
export const test = base.extend<object, { secureOrigin: string }>({
  secureOrigin: [
    async ({}, use) => {
      const dir = mkdtempSync(join(tmpdir(), "panda-e2e-tls-"));
      const key = join(dir, "key.pem");
      const cert = join(dir, "cert.pem");
      execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=localhost", "-keyout", key, "-out", cert], { stdio: "ignore" });
      const server = createServer({ key: readFileSync(key), cert: readFileSync(cert) }, (req, res) => {
        // Host 原样带过去：server action 要求 Origin 和 Host 一致。
        const upstream = request({ host: "localhost", port: E2E_PORT, path: req.url, method: req.method, headers: { ...req.headers, "x-forwarded-proto": "https" } }, (answer) => {
          res.writeHead(answer.statusCode!, answer.headers);
          answer.pipe(res);
        });
        upstream.on("error", () => res.destroy());
        res.on("close", () => upstream.destroy());
        req.pipe(upstream);
      });
      rmSync(dir, { recursive: true, force: true });
      await new Promise<void>((resolve) => server.listen(0, "localhost", resolve));
      await use(`https://localhost:${(server.address() as AddressInfo).port}`);
      server.closeAllConnections();
      server.close();
    },
    { scope: "worker" },
  ],
  baseURL: async ({ secureOrigin }, provide) => provide(secureOrigin), // 不叫 use：ESLint 会当成 React Hook
});
