import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

const isProd = process.env.NODE_ENV === "production";

// CSP：没用 nonce（nonce 要求所有页面动态渲染，与 cacheComponents / 静态外壳冲突），所以脚本和样式允许 'unsafe-inline'（Next 的水合脚本是内联的）。
// 其余收得很紧：只允许同源脚本 / 连接 / 表单，禁止被嵌入（frame-ancestors）、禁止 object / base 劫持。菜品图片来自总部填的任意 https 地址，所以 img-src 放开 https。
// 开发模式不设 CSP（HMR 和 React 调试需要 eval / websocket）。
const csp = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  // 订座编号在 URL 里：跨站只给来源，不给完整路径。
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
  ...(isProd ? [{ key: "Content-Security-Policy", value: csp }] : []),
];

// 不该被搜索引擎收录的路径（URL 不带语种前缀，这里写的就是对外路径）。页面本身的 metadata / robots.txt 是另外两道。
const noindexPaths = ["/hq/:path*", "/branch/:path*", "/login", "/forbidden", "/t/:path*", "/book/r/:path*", "/api/:path*"];

const nextConfig: NextConfig = {
  // `pnpm local` 把生产构建放到 .local/next，不和 next dev、pnpm build / e2e 抢 .next。
  distDir: process.env.NEXT_DIST_DIR || ".next",
  // 自托管容器：生成 .next/standalone（含 server.js 和运行必需的依赖），Dockerfile 用它。
  output: "standalone",
  poweredByHeader: false,
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      ...noindexPaths.map((source) => ({ source, headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }] })),
    ];
  },
  cacheComponents: true,
  partialPrefetching: true,
  // 启用 forbidden() / unauthorized()：数据访问层鉴权失败时渲染 403 页面。
  experimental: { authInterrupts: true },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default createNextIntlPlugin()(nextConfig);
