import type { CSSProperties } from "react";

// 正文内联图片（base64）工具。
//
// 图片不额外落盘：粘贴的图片压缩后以 data URL 直接写进正文
// （`![图片](data:image/webp;base64,...)`），随便笺 / 待办 / 倒计时一起持久化。
// 正文其余部分仍是纯文本，只有这种图片标记会被渲染成图片。

export const DATA_URL_RE = /data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=]+/g;
/** 图片标记：![说明](data URL) */
const IMAGE_MARK_RE = /!\[([^\]\n]*)\]\((data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=]+)\)/g;

/** 说明末尾的显示尺寸：`说明|宽%` 或 `说明|宽%x宽高比`。
 *  宽度按所在容器宽度的百分比记（弹窗缩放 / 绳上卡片里都按比例跟随）；
 *  只有宽度时高度按原图比例，带宽高比时按该比例拉伸 */
// Markdown 序列化可能把 | 转义成 \|，两种都认
const SIZE_RE = /^(.*?)\\?\|(\d{1,3}(?:\.\d+)?)%(?:x(\d{1,3}(?:\.\d+)?))?$/;

/** 显示尺寸：pct 宽度百分比（1~100），ratio 宽高比（无 = 原图比例） */
export type ImageSize = { pct?: number; ratio?: number };

const round = (v: number, n: number) => Number(v.toFixed(n));

/** 图片说明 + 显示尺寸后缀（说明里的 ] | 与换行会破坏标记，去掉） */
export function altWithSize(alt: string, size?: ImageSize): string {
  let tail = "";
  if (size?.pct && size.pct > 0 && size.pct < 100) {
    tail = `|${round(size.pct, 1)}%` + (size.ratio && size.ratio > 0 ? `x${round(size.ratio, 3)}` : "");
  } else if (size?.pct && size.ratio) {
    tail = `|100%x${round(size.ratio, 3)}`;
  }
  return `${alt.replace(/[\]\n|\\]/g, "")}${tail}`;
}

/** 生成图片标记 */
export function imageMark(src: string, alt: string, size?: ImageSize): string {
  return `![${altWithSize(alt, size)}](${src})`;
}

/** 拆出说明与显示尺寸 */
export function parseAlt(raw: string): { alt: string } & ImageSize {
  const m = SIZE_RE.exec(raw);
  if (!m) return { alt: raw };
  const pct = Math.min(100, Number(m[2]) || 0) || undefined;
  const ratio = m[3] ? Number(m[3]) || undefined : undefined;
  return { alt: m[1], pct, ratio };
}

/** 显示尺寸的内联样式（React 侧只读展示用） */
export function imageSizeStyle(size?: ImageSize): CSSProperties | undefined {
  if (!size?.pct) return undefined;
  return { width: `${size.pct}%`, height: "auto", ...(size.ratio ? { aspectRatio: String(size.ratio) } : {}) };
}

/** DOM 图片应用显示尺寸（同时记在 data-pct / data-ratio，序列化时读回） */
export function applyImageSize(img: HTMLImageElement, size?: ImageSize) {
  img.removeAttribute("style");
  delete img.dataset.pct;
  delete img.dataset.ratio;
  if (!size?.pct) return;
  img.dataset.pct = String(round(size.pct, 1));
  img.style.width = `${round(size.pct, 1)}%`;
  img.style.height = "auto";
  if (size.ratio) {
    img.dataset.ratio = String(round(size.ratio, 3));
    img.style.aspectRatio = String(round(size.ratio, 3));
  }
}

/** 读回 DOM 图片上记的显示尺寸 */
export function readImageSize(img: HTMLElement): ImageSize | undefined {
  const pct = Number(img.dataset.pct) || undefined;
  if (!pct) return undefined;
  return { pct, ratio: Number(img.dataset.ratio) || undefined };
}

/** 纯文本摘要用：图片标记替换为文字（列表预览 / 拖影） */
export function stripImages(text: string, label = "[图片]"): string {
  if (!text) return text;
  return text.replace(IMAGE_MARK_RE, label).replace(DATA_URL_RE, label);
}

export type Segment =
  | { type: "text"; text: string }
  | ({ type: "image"; src: string; alt: string } & ImageSize);

/** 正文切分为「文本 / 图片」片段 */
export function splitImages(text: string): Segment[] {
  const out: Segment[] = [];
  if (!text) return out;
  let last = 0;
  IMAGE_MARK_RE.lastIndex = 0;
  for (let m = IMAGE_MARK_RE.exec(text); m; m = IMAGE_MARK_RE.exec(text)) {
    if (m.index > last) out.push({ type: "text", text: text.slice(last, m.index) });
    out.push({ type: "image", src: m[2], ...parseAlt(m[1]) });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ type: "text", text: text.slice(last) });
  return out;
}

/** 正文是否含图片 */
export function hasImages(text: string): boolean {
  if (!text || text.indexOf("![") < 0) return false;
  IMAGE_MARK_RE.lastIndex = 0;
  const r = IMAGE_MARK_RE.test(text);
  IMAGE_MARK_RE.lastIndex = 0;
  return r;
}

/** 把剪贴板里的图片压缩成 data URL：最长边 ≤ 1280，优先 webp（保留透明），失败回落 jpeg */
export async function imageFileToDataUrl(file: Blob, maxSide = 1280): Promise<string> {
  const bmp = await createImageBitmap(file);
  const k = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
  const w = Math.max(1, Math.round(bmp.width * k));
  const h = Math.max(1, Math.round(bmp.height * k));
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const g = c.getContext("2d");
  if (!g) throw new Error("no 2d context");
  g.drawImage(bmp, 0, 0, w, h);
  bmp.close?.();
  return canvasToDataUrl(c, 0.82);
}

/** 画布是否含透明像素（隔 4 字节读 alpha，遇到第一个非不透明即返回） */
function hasAlpha(c: HTMLCanvasElement): boolean {
  const g = c.getContext("2d");
  if (!g) return false;
  try {
    const d = g.getImageData(0, 0, c.width, c.height).data;
    for (let i = 3; i < d.length; i += 4) if (d[i] < 255) return true;
  } catch {
    return true; // 读不了像素（理论上不会）：按含透明处理，宁可大也不丢透明
  }
  return false;
}

/**
 * 画布导出 data URL：优先 webp（体积小且保留透明）。
 * webp 编码不支持时（macOS WKWebView）：含透明用 png（jpeg 会把透明变黑），
 * 否则用 jpeg（png 体积是 jpeg 的十几倍）。Windows WebView2 支持 webp，不会走到回落分支
 */
export function canvasToDataUrl(c: HTMLCanvasElement, quality: number): string {
  const url = c.toDataURL("image/webp", quality);
  if (url.startsWith("data:image/webp")) return url;
  return hasAlpha(c) ? c.toDataURL("image/png") : c.toDataURL("image/jpeg", Math.max(quality, 0.85));
}
