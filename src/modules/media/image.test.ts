import sharp from "sharp";
import { describe, expect, test } from "vitest";
import { ImageError, processImage } from "./image";
import { MAX_OUTPUT_BYTES, MAX_UPLOAD_BYTES, mediaHash, mediaUrl } from "./limits";

const opts = { aspect: 4 / 3, maxWidth: 1200, focus: { x: 0.5, y: 0.5 } };
const red = { r: 220, g: 0, b: 0 };
const blue = { r: 0, g: 0, b: 220 };
const solid = (width: number, height: number, background = red) => sharp({ create: { width, height, channels: 3, background } });
const code = (input: Buffer) =>
  processImage(input, opts).then(
    () => "accepted",
    (e) => (e instanceof ImageError ? e.code : String(e)),
  );

/** 左红右蓝的图。 */
const split = async (width: number, height: number) =>
  solid(width, height)
    .composite([{ input: await solid(width / 2, height, blue).png().toBuffer(), left: width / 2, top: 0 }])
    .png()
    .toBuffer();

const colourAt = async (image: Buffer, x: number, y: number) => {
  const { data, info } = await sharp(image).raw().toBuffer({ resolveWithObject: true });
  const i = (y * info.width + x) * info.channels;
  return data[i]! > data[i + 2]! ? "red" : "blue";
};

describe("processImage", () => {
  test.each(["jpeg", "png", "webp"] as const)("accepts %s and outputs a 4:3 WebP no wider than 1200", async (format) => {
    const out = await processImage(await solid(2000, 1800)[format]().toBuffer(), opts);
    const meta = await sharp(out.data).metadata();
    expect(meta.format).toBe("webp");
    expect([out.width, out.height, meta.width, meta.height]).toEqual([1200, 900, 1200, 900]);
  });

  test("small images are cropped but not enlarged", async () => {
    const out = await processImage(await solid(400, 400).jpeg().toBuffer(), opts);
    expect([out.width, out.height]).toEqual([400, 300]);
  });

  test("honours EXIF orientation, applies the crop position, and strips metadata", async () => {
    // 存的是 400×200（左红右蓝），EXIF 6 = 显示时顺时针转 90°：变成 200×400，上红下蓝。
    const input = await sharp(await split(400, 200))
      .jpeg({ quality: 95 })
      .withExif({ IFD0: { Copyright: "secret-location" } })
      .withMetadata({ orientation: 6 })
      .toBuffer();
    expect((await sharp(input).metadata()).orientation).toBe(6);

    const top = await processImage(input, { ...opts, focus: { x: 0.5, y: 0 } });
    const bottom = await processImage(input, { ...opts, focus: { x: 0.5, y: 1 } });
    expect([top.width, top.height]).toEqual([200, 150]);
    expect(await colourAt(top.data, 100, 75)).toBe("red");
    expect(await colourAt(bottom.data, 100, 75)).toBe("blue");

    const meta = await sharp(top.data).metadata();
    expect(meta.exif).toBeUndefined();
    expect(meta.orientation).toBeUndefined();
    expect(top.data.includes("secret-location")).toBe(false);
  });

  test("a noisy photo is squeezed to 200 KB or less", async () => {
    const noisy = await sharp({
      create: { width: 1600, height: 1200, channels: 3, background: red, noise: { type: "gaussian", mean: 128, sigma: 80 } },
    })
      .jpeg({ quality: 90 })
      .toBuffer();
    const out = await processImage(noisy, opts);
    expect(out.data.length).toBeLessThanOrEqual(MAX_OUTPUT_BYTES);
    expect(out.width / out.height).toBeCloseTo(4 / 3, 1);
  });

  test("rejects files that are not one of the three formats", async () => {
    expect(await code(Buffer.from("definitely not an image, just text"))).toBe("unsupported");
    expect(await code(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"><script>1</script></svg>'))).toBe("unsupported");
    expect(await code(await solid(8, 8).gif().toBuffer())).toBe("unsupported");
    expect(await code(Buffer.alloc(0))).toBe("unsupported");
  });

  test("rejects broken and truncated files", async () => {
    expect(await code(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(200, 7)]))).toBe("corrupt");
    const jpeg = await sharp(await split(400, 400)).jpeg().toBuffer();
    expect(await code(jpeg.subarray(0, Math.floor(jpeg.length / 2)))).toBe("corrupt");
  });

  test("rejects animated WebP and APNG", async () => {
    const frames = [await solid(16, 16).png().toBuffer(), await solid(16, 16, blue).png().toBuffer()];
    const animated = await sharp(frames, { join: { animated: true } }).webp().toBuffer();
    expect((await sharp(animated).metadata()).pages).toBe(2);
    expect(await code(animated)).toBe("animated");

    const png = await solid(16, 16).png().toBuffer();
    const idat = png.indexOf("IDAT") - 4;
    const actl = Buffer.from([0, 0, 0, 8, ..."acTL".split("").map((c) => c.charCodeAt(0)), 0, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(await code(Buffer.concat([png.subarray(0, idat), actl, png.subarray(idat)]))).toBe("animated");
  });

  test("rejects oversized files and pixel bombs", async () => {
    const big = Buffer.alloc(MAX_UPLOAD_BYTES + 1);
    big.set([0xff, 0xd8, 0xff]);
    expect(await code(big)).toBe("tooLarge");

    const bomb = await solid(8000, 8000).png({ compressionLevel: 9 }).toBuffer(); // 64MP，文件本身很小
    expect(bomb.length).toBeLessThan(MAX_UPLOAD_BYTES);
    expect(await code(bomb)).toBe("tooManyPixels");
  }, 30_000);
});

test("media URLs round-trip and nothing else is taken for one", () => {
  const hash = "a".repeat(64);
  expect(mediaHash(mediaUrl(hash))).toBe(hash);
  for (const url of [null, "", "https://cdn.example.com/a.webp", `/media/${hash}.png`, `/media/${"A".repeat(64)}.webp`, `/media/../${hash}.webp`])
    expect(mediaHash(url)).toBeNull();
});
