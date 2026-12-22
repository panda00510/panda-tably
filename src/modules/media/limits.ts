/** 上传限制和地址格式。纯常量和纯函数，客户端组件和服务端共用。 */

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
/** 解码前看像素数：挡住「文件很小、展开后几个 GB」的解压炸弹。60MP 够 48MP 的手机原图。 */
export const MAX_INPUT_PIXELS = 60_000_000;
export const ACCEPTED_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
export const MAX_OUTPUT_BYTES = 200 * 1024;

export type ImageErrorCode = "tooLarge" | "unsupported" | "animated" | "tooManyPixels" | "corrupt";

/** 裁剪位置：0 = 靠左 / 靠上，1 = 靠右 / 靠下，和 CSS object-position 的百分比是同一个含义。 */
export type CropFocus = { x: number; y: number };

const URL_PATTERN = /^\/media\/([0-9a-f]{64})\.webp$/;

export const mediaUrl = (hash: string) => `/media/${hash}.webp`;

/** 本站图片地址 → 内容哈希；外链或其他字符串返回 null。 */
export const mediaHash = (url: string | null | undefined) => (url ? (URL_PATTERN.exec(url)?.[1] ?? null) : null);
