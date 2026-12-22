import sharp from "sharp";
import { MAX_INPUT_PIXELS, MAX_OUTPUT_BYTES, MAX_UPLOAD_BYTES, type CropFocus, type ImageErrorCode } from "./limits";

export class ImageError extends Error {
  constructor(readonly code: ImageErrorCode) {
    super(`Image rejected: ${code}`);
  }
}

/** 按文件头判断格式。只把这三种交给解码器：SVG、GIF、TIFF 等根本不会被解析。 */
function sniff(b: Buffer): "jpeg" | "png" | "webp" | null {
  if (b.length < 12) return null;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpeg";
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP") return "webp";
  return null;
}

/** APNG 的动画控制块 acTL 在第一个 IDAT 之前。libvips 只会读第一帧，所以要自己认出来。 */
const isAnimatedPng = (b: Buffer) => {
  const actl = b.indexOf("acTL", 8, "latin1");
  return actl !== -1 && actl < b.indexOf("IDAT", 8, "latin1");
};

export type ProcessedImage = { data: Buffer; width: number; height: number };

/**
 * 把上传的文件重新解码、按 EXIF 方向摆正、按给定比例裁剪缩小、编码成 ≤ 200KB 的 WebP。
 * 输出不带任何原始元数据（EXIF 里常有拍摄地点）。解不开的一律拒绝，绝不原样保存。
 */
export async function processImage(
  input: Buffer,
  { aspect, maxWidth, focus }: { aspect: number; maxWidth: number; focus: CropFocus },
): Promise<ProcessedImage> {
  if (input.length > MAX_UPLOAD_BYTES) throw new ImageError("tooLarge");
  const kind = sniff(input);
  if (!kind) throw new ImageError("unsupported");
  if (kind === "png" && isAnimatedPng(input)) throw new ImageError("animated");

  // metadata() 只读文件头，不展开像素，所以这里先不设上限，好给出明确的「像素太多」提示。
  const meta = await sharp(input, { limitInputPixels: false })
    .metadata()
    .catch(() => {
      throw new ImageError("corrupt");
    });
  if ((meta.pages ?? 1) > 1) throw new ImageError("animated");
  if (meta.width * meta.height > MAX_INPUT_PIXELS) throw new ImageError("tooManyPixels");

  const { width, height } = meta.autoOrient;
  const wide = width / height > aspect;
  const cropWidth = wide ? Math.max(1, Math.round(height * aspect)) : width;
  const cropHeight = wide ? height : Math.max(1, Math.round(width / aspect));
  const clamp = (n: number) => Math.min(1, Math.max(0, n));
  const outWidth = Math.min(maxWidth, cropWidth);

  const raw = await sharp(input, { limitInputPixels: MAX_INPUT_PIXELS, failOn: "error" })
    .autoOrient()
    .extract({
      left: Math.round((width - cropWidth) * clamp(focus.x)),
      top: Math.round((height - cropHeight) * clamp(focus.y)),
      width: cropWidth,
      height: cropHeight,
    })
    .resize(outWidth, Math.max(1, Math.round(outWidth / aspect)))
    .toColourspace("srgb")
    .raw()
    .toBuffer({ resolveWithObject: true })
    .catch(() => {
      throw new ImageError("corrupt");
    });

  // 先降质量，还超就缩小尺寸；尺寸每轮缩到 3/4，一定收敛。
  const { info } = raw;
  for (let scale = 1; ; scale *= 0.75) {
    const w = Math.max(1, Math.round(info.width * scale));
    const h = Math.max(1, Math.round(info.height * scale));
    for (const quality of [82, 70, 58, 46]) {
      const data = await sharp(raw.data, { raw: { width: info.width, height: info.height, channels: info.channels } })
        .resize(w, h)
        .webp({ quality })
        .toBuffer();
      if (data.length <= MAX_OUTPUT_BYTES) return { data, width: w, height: h };
    }
  }
}
