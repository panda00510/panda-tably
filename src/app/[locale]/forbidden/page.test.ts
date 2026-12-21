import { expect, test, vi } from "vitest";
import ForbiddenPage from "./page";

// proxy 把越权请求改写到这页；这页必须以 forbidden() 中断，Next 才会给出 HTTP 403。
test("the forbidden route raises a 403", () => {
  // next.config.ts 的 experimental.authInterrupts 在构建时注入成这个环境变量；Vitest 不经过 Next 构建，手动打开。
  vi.stubEnv("__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS", "true");
  expect(() => ForbiddenPage()).toThrow(expect.objectContaining({ digest: "NEXT_HTTP_ERROR_FALLBACK;403" }));
  vi.unstubAllEnvs();
});
