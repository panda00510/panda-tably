import createMiddleware from "next-intl/middleware";
import { NextResponse, type NextRequest } from "next/server";
import { decidePath, SESSION_COOKIE, sessionCookieOptions, validateSession } from "@/modules/auth";
import { routing } from "./i18n/routing";

const handleI18nRouting = createMiddleware(routing);

// 只有这些路径需要查员工会话；C 端页面不碰数据库。
const STAFF_PATHS = /^\/(login|hq|branch)(\/|$)/;

/**
 * 1. next-intl：按 cookie / Accept-Language 定语种，内部改写到 /[locale]/…（地址栏不变）。
 * 2. 员工路径：渲染前校验会话与权限，返回真实的 302 / 403 状态码（页面开始流式输出后就改不了状态码了）。
 *    页面和 server action 内部还会用 requireBranchAccess 等再查一次，这里不是唯一防线。
 */
export default async function proxy(request: NextRequest) {
  const response = handleI18nRouting(request);
  const rewrite = response.headers.get("x-middleware-rewrite");
  if (!rewrite) return response; // next-intl 自己发了重定向（如 /zh → /）

  const [, locale, ...rest] = new URL(rewrite).pathname.split("/");
  const pathname = "/" + rest.join("/");
  if (!STAFF_PATHS.test(pathname)) return response;
  // server action 的 POST 不在这里拦：307 / 改写会把它送到没有这个 action 的页面，浏览器只拿到 409「找不到 action」，
  // 员工只看到「请检查网络后重试」之类的提示。放行后由 action 自己查权限（跳登录或 403）；action 本来就能从任何地址调用。
  if (request.method === "POST" && request.headers.has("next-action")) return response;

  const token = request.cookies.get(SESSION_COOKIE)?.value;
  let session: Awaited<ReturnType<typeof validateSession>> = null;
  try {
    session = token ? await validateSession(token) : null;
  } catch (e) {
    // 数据库忙或连不上：放行（这里抛错只会给出一页没有重试的裸 500）。页面、action、接口都自己查权限，
    // 查不了就报错，由出错页给提示和重试，什么数据也不会露出。
    console.error("[proxy] 会话校验失败：", e instanceof Error ? e.message : e);
    return response;
  }
  const decision = decidePath(pathname, session?.staff ?? null);

  let result: NextResponse = response;
  if (decision.kind === "login") {
    const login = new URL("/login", request.url);
    login.searchParams.set("next", request.nextUrl.pathname + request.nextUrl.search);
    result = NextResponse.redirect(login);
  } else if (decision.kind === "redirect") {
    result = NextResponse.redirect(new URL(decision.to, request.url));
  } else if (decision.kind === "forbidden") {
    // 状态码由改写目标给出：/forbidden 页面调用 forbidden()，返回真实的 403。
    result = NextResponse.rewrite(new URL(`/${locale}/forbidden`, request.url), { headers: response.headers });
  }

  if (token && !session) result.cookies.delete(SESSION_COOKIE); // 失效的 cookie 顺手清掉
  if (token && session?.renewedUntil) result.cookies.set(SESSION_COOKIE, token, sessionCookieOptions(session.renewedUntil));
  return result;
}

export const config = {
  // 跳过 /api、Next 内部路径和带扩展名的静态文件。
  matcher: "/((?!api|_next|_vercel|.*\\..*).*)",
};
