import { getImage, mediaHash } from "@/modules/media";

// GET /media/<内容哈希>.webp：菜品照片，食客页也要用，所以不要登录。地址带内容哈希，可以永久缓存。
// 路径带扩展名，proxy（语种改写）不会碰它。
export async function GET(_request: Request, ctx: RouteContext<"/media/[hash]">) {
  const hash = mediaHash(`/media/${(await ctx.params).hash}`);
  const data = hash ? await getImage(hash) : null;
  if (!data) return new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });
  return new Response(new Uint8Array(data), {
    headers: {
      "Content-Type": "image/webp",
      "Content-Length": String(data.length),
      "Cache-Control": "public, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
