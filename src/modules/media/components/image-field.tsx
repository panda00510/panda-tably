"use client";

import { Camera, ImagePlus, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { ACCEPTED_TYPES, MAX_UPLOAD_BYTES, mediaHash, type ImageErrorCode } from "../limits";

type ErrorCode = ImageErrorCode | "forbidden" | "failed";
type Picked = { file: File; src: string };

type Props = {
  /** 当前图片地址（本站 /media/… 或 https 外链），没有图为 null。 */
  value: string | null;
  onChange: (url: string | null) => void;
  /** 选了照片但还没上传 / 正在上传时为 true，表单应当先别提交。 */
  onPendingChange: (pending: boolean) => void;
  /** 宽 / 高。 */
  aspect: number;
  /** 接收原始文件的地址，裁剪位置放在 ?x=&y=，成功返回 { url }。 */
  uploadUrl: string;
  /** 服务端指出这个字段有问题时的提示。 */
  error?: string | false;
};

/** 选照片（手机上可直接拍）→ 拖动决定裁哪一块 → 上传。预览用 object-fit: cover + object-position，和服务端裁法一致。 */
export function ImageField({ value, onChange, onPendingChange, aspect, uploadUrl, error: fieldError }: Props) {
  const t = useTranslations("PhotoField");
  const id = useId();
  const [picked, setPicked] = useState<Picked | null>(null);
  const [focus, setFocus] = useState({ x: 0.5, y: 0.5 });
  const [ratio, setRatio] = useState<number | null>(null); // 选中照片的宽高比
  const [progress, setProgress] = useState<number | null>(null); // 0–1；null = 没在上传
  const [error, setError] = useState<ErrorCode | null>(null);
  const [broken, setBroken] = useState<string | null>(null);
  const request = useRef<XMLHttpRequest | null>(null);
  const drag = useRef<{ x: number; y: number; focus: { x: number; y: number } } | null>(null);
  const pickInput = useRef<HTMLInputElement>(null);
  const cameraInput = useRef<HTMLInputElement>(null);

  const uploading = progress !== null;
  // 照片比框更宽就左右挪，更高就上下挪；正好同比例时没什么可调的。
  const axis = ratio === null || Math.abs(ratio - aspect) < 0.01 ? null : ratio > aspect ? "x" : "y";

  const reset = () => {
    request.current?.abort();
    request.current = null;
    if (picked) URL.revokeObjectURL(picked.src);
    setPicked(null);
    setRatio(null);
    setProgress(null);
    setFocus({ x: 0.5, y: 0.5 });
    onPendingChange(false);
  };

  const choose = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = ""; // 同一个文件可以再选一次
    if (!file) return;
    reset();
    setError(null);
    if (file.size > MAX_UPLOAD_BYTES) return setError("tooLarge");
    if (file.type && !(ACCEPTED_TYPES as readonly string[]).includes(file.type)) return setError("unsupported");
    setPicked({ file, src: URL.createObjectURL(file) });
    onPendingChange(true);
  };

  const upload = () => {
    if (!picked) return;
    setError(null);
    setProgress(0);
    const xhr = new XMLHttpRequest();
    request.current = xhr;
    const fail = (code: ErrorCode) => {
      setProgress(null);
      setError(code);
    };
    xhr.open("POST", `${uploadUrl}?x=${focus.x.toFixed(4)}&y=${focus.y.toFixed(4)}`);
    xhr.setRequestHeader("Content-Type", picked.file.type || "application/octet-stream");
    xhr.upload.onprogress = (e) => e.lengthComputable && setProgress(e.loaded / e.total);
    xhr.onerror = () => fail("failed");
    xhr.onload = () => {
      let body: { url?: string; error?: string } = {};
      try {
        body = JSON.parse(xhr.responseText);
      } catch {}
      if (xhr.status === 200 && body.url) {
        onChange(body.url);
        reset();
        return;
      }
      if (xhr.status === 401 || xhr.status === 403) return fail("forbidden");
      const known = ["tooLarge", "unsupported", "animated", "tooManyPixels", "corrupt"] as const;
      fail(known.find((c) => c === body.error) ?? "failed");
    };
    xhr.send(picked.file);
  };

  const move = (e: React.PointerEvent<HTMLDivElement>) => {
    const start = drag.current;
    if (!start || !axis || ratio === null) return;
    const box = e.currentTarget.getBoundingClientRect();
    const overflow = axis === "x" ? box.height * ratio - box.width : box.width / ratio - box.height;
    const delta = axis === "x" ? e.clientX - start.x : e.clientY - start.y;
    setFocus({ ...start.focus, [axis]: Math.min(1, Math.max(0, start.focus[axis] - delta / overflow)) });
  };

  const frame = "w-full max-w-sm overflow-hidden rounded-2xl";
  const link = value && !mediaHash(value) ? value : "";

  return (
    <div className="space-y-3">
      <input ref={pickInput} type="file" accept={ACCEPTED_TYPES.join(",")} onChange={choose} className="hidden" />
      <input ref={cameraInput} type="file" accept="image/*" capture="environment" onChange={choose} className="hidden" />

      {picked ? (
        <div className="space-y-3">
          <div
            className={cn(frame, "relative touch-none bg-muted select-none", axis && !uploading && "cursor-grab active:cursor-grabbing")}
            style={{ aspectRatio: aspect }}
            onPointerDown={(e) => {
              if (uploading) return;
              e.currentTarget.setPointerCapture(e.pointerId);
              drag.current = { x: e.clientX, y: e.clientY, focus };
            }}
            onPointerMove={move}
            onPointerUp={() => (drag.current = null)}
            onPointerCancel={() => (drag.current = null)}
          >
            {/* eslint-disable-next-line @next/next/no-img-element -- 本地 blob 预览 */}
            <img
              src={picked.src}
              alt={t("previewAlt")}
              draggable={false}
              className="size-full object-cover"
              style={{ objectPosition: `${focus.x * 100}% ${focus.y * 100}%` }}
              onLoad={(e) => setRatio(e.currentTarget.naturalWidth / e.currentTarget.naturalHeight)}
              onError={() => {
                reset();
                setError("corrupt");
              }}
            />
          </div>

          {axis && !uploading && (
            <label className="block max-w-sm space-y-1 text-sm">
              <span className="text-muted-foreground">{t(axis === "x" ? "positionX" : "positionY")}</span>
              <input
                type="range"
                min={0}
                max={100}
                value={Math.round(focus[axis] * 100)}
                onChange={(e) => setFocus({ ...focus, [axis]: Number(e.target.value) / 100 })}
                className="block h-10 w-full accent-primary"
              />
            </label>
          )}

          {uploading && (
            <div className="max-w-sm space-y-1.5" aria-live="polite">
              <div
                role="progressbar"
                aria-label={t("uploading")}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(progress * 100)}
                className="h-2 overflow-hidden rounded-full bg-muted"
              >
                <div className="h-full bg-primary transition-[width] motion-reduce:transition-none" style={{ width: `${progress * 100}%` }} />
              </div>
              <p className="text-sm text-muted-foreground tabular-nums">
                {progress < 1 ? `${t("uploading")} ${Math.round(progress * 100)}%` : t("processing")}
              </p>
            </div>
          )}

          <div className="flex flex-wrap gap-2">
            <Button type="button" className="h-10" onClick={upload} disabled={uploading || ratio === null}>
              {t("use")}
            </Button>
            <Button
              type="button"
              variant="ghost"
              className="h-10"
              onClick={() => {
                reset();
                setError(null);
              }}
            >
              {t("cancel")}
            </Button>
          </div>
        </div>
      ) : value ? (
        <div className="space-y-3">
          <div className={cn(frame, "flex items-center justify-center bg-muted")} style={{ aspectRatio: aspect }}>
            {broken === value ? (
              <p className="px-4 text-center text-sm text-muted-foreground">{t("broken")}</p>
            ) : (
              // eslint-disable-next-line @next/next/no-img-element -- 外链可能是任意域名，不走 next/image
              <img src={value} alt={t("currentAlt")} onError={() => setBroken(value)} className="size-full object-cover" />
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" className="h-10" onClick={() => pickInput.current?.click()}>
              <ImagePlus aria-hidden />
              {t("replace")}
            </Button>
            <Button type="button" variant="outline" className="hidden h-10 pointer-coarse:inline-flex" onClick={() => cameraInput.current?.click()}>
              <Camera aria-hidden />
              {t("camera")}
            </Button>
            <Button type="button" variant="ghost" className="h-10 text-muted-foreground" onClick={() => onChange(null)}>
              <Trash2 aria-hidden />
              {t("remove")}
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" className="h-11 px-4" onClick={() => pickInput.current?.click()}>
            <ImagePlus aria-hidden />
            {t("add")}
          </Button>
          <Button type="button" variant="outline" className="hidden h-11 px-4 pointer-coarse:inline-flex" onClick={() => cameraInput.current?.click()}>
            <Camera aria-hidden />
            {t("camera")}
          </Button>
        </div>
      )}

      {error || fieldError ? (
        <p role="alert" className="text-sm text-destructive">
          {error ? t(`errors.${error}`) : fieldError}
        </p>
      ) : (
        <p className="text-sm text-muted-foreground">{t("hint")}</p>
      )}

      {!picked && (
        <details className="text-sm">
          <summary className="cursor-pointer py-2 text-muted-foreground hover:text-foreground">{t("useLink")}</summary>
          <div className="space-y-1.5 pt-1">
            <label htmlFor={`${id}-link`} className="sr-only">
              {t("link")}
            </label>
            <Input
              id={`${id}-link`}
              type="url"
              inputMode="url"
              spellCheck={false}
              placeholder="https://"
              value={link}
              onChange={(e) => onChange(e.target.value.trim() || null)}
              className="h-10"
            />
          </div>
        </details>
      )}
    </div>
  );
}
