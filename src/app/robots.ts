import type { MetadataRoute } from "next";

// 员工后台、登录页、接口、桌边点单页（/t/<token>）和订座确认页（/book/r/<编号>）都不该出现在搜索结果里。
// robots.txt 只是礼貌性请求；真正的保险是同样路径上的 X-Robots-Tag: noindex 响应头（next.config.ts）和页面 metadata。
export default function robots(): MetadataRoute.Robots {
  return { rules: { userAgent: "*", allow: "/", disallow: ["/hq", "/branch", "/login", "/api", "/t/", "/book/r/"] } };
}
