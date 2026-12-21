import QRCode from "qrcode";

/**
 * 桌台二维码里的链接路径：`/t/<token>`，拼上站点地址就是食客扫码后打开的页面（M4.4 实现，现在还没有这个页面）。
 * token 的性质见 generateQrToken；路径不含语种前缀，食客端按 cookie / 浏览器语言选语种。
 */
export const tableGuestPath = (token: string) => `/t/${token}`;

/** 把链接画成 SVG 字符串（黑白、纠错等级 M、四周留 2 格白边）。浏览器和 Node 都能跑。 */
export const renderQrSvg = (url: string) => QRCode.toString(url, { type: "svg", margin: 2, errorCorrectionLevel: "M" });

/** 用 data URL 显示 SVG：放进 <img>，不用 dangerouslySetInnerHTML。 */
export const svgDataUrl = (svg: string) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;

/** 高分辨率 PNG（给打印店、设计软件用）。只在浏览器里调用。 */
export const renderQrPng = (url: string) => QRCode.toDataURL(url, { width: 1024, margin: 2, errorCorrectionLevel: "M" });
