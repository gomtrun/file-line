import { ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

/**
 * 图片标注公共模块：区域截图窗口（ScreenshotOverlay）与正文图片查看窗口（ImageViewer）共用。
 * 包含标注数据结构、绘制 / 命中检测等纯函数、标注状态 hook 以及底部工具栏 / 选中框 / 文字输入框组件。
 * 标注坐标统一为「标注区局部逻辑坐标」（截图为选区，查看窗口为图片显示区）。
 */

export type Rect = { x: number; y: number; w: number; h: number };
export type Handle = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";
export type Tool = "rect" | "ellipse" | "arrow" | "brush" | "text" | "mosaic";

/** 已提交的标注（选区局部逻辑坐标，随选区一起移动） */
export type Shape =
  | { kind: "rect"; x: number; y: number; w: number; h: number; color: string; width: number }
  | { kind: "ellipse"; x: number; y: number; w: number; h: number; color: string; width: number }
  | { kind: "arrow"; x1: number; y1: number; x2: number; y2: number; color: string; width: number }
  | { kind: "brush"; pts: [number, number][]; color: string; width: number }
  | { kind: "text"; x: number; y: number; text: string; color: string; width: number }
  | { kind: "mosaic"; pts: [number, number][]; width: number };

export type DragMode =
  | { kind: "new"; ax: number; ay: number }
  | { kind: "move"; dx: number; dy: number }
  | { kind: "resize"; handle: Handle; start: Rect }
  | { kind: "draw" }
  | { kind: "shape"; idx: number; sx: number; sy: number; start: Shape[]; moved: boolean }
  | { kind: "shape-resize"; handle: Handle; idx: number; start: Shape[]; startBox: Rect; moved: boolean };

/** 正在绘制的标注（pointerup 时校验后转为 Shape） */
export type Draft =
  | { kind: "rect"; ax: number; ay: number; x: number; y: number }
  | { kind: "ellipse"; ax: number; ay: number; x: number; y: number }
  | { kind: "arrow"; x1: number; y1: number; x2: number; y2: number }
  | { kind: "brush"; pts: [number, number][] }
  | { kind: "mosaic"; pts: [number, number][] };

/** 正在编辑的文字（idx 为被重新编辑的已有文字下标） */
export type TextEdit = { x: number; y: number; text: string; color: string; width: number; idx: number | null };

/** 撤回 / 前进历史：整组快照 */
export type History = { past: Shape[][]; cur: Shape[]; future: Shape[][] };

/** 非马赛克标注（直接描边绘制，可改颜色） */
export type PaintableShape = Exclude<Shape, { kind: "mosaic" }>;

/** 有效选区最小边长（逻辑像素），小于此视为单击 */
export const MIN_PX = 4;
export const HANDLES: Handle[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];
export const TOOLS: Tool[] = ["rect", "ellipse", "arrow", "brush", "text", "mosaic"];
/** 形状 / 画笔线宽（逻辑像素）三档；文字按档位映射字号 */
export const SIZES = [3, 6, 12];
export const SIZE_DOTS: Record<number, number> = { 3: 5, 6: 9, 12: 13 };
/** 文字快速档位（T 图标快选）对应的字号 */
export const TEXT_SIZES = [16, 24, 36];
/** T 图标尺寸（随档位变大） */
export const T_ICON: Record<number, number> = { 16: 11, 24: 14, 36: 18 };
/** 字号下拉的常用跨度（12~128） */
export const FONT_CHOICES = [12, 14, 16, 18, 20, 24, 28, 32, 36, 40, 48, 56, 64, 80, 96, 128];
export const FONT_FAMILY = '"Microsoft YaHei", "PingFang SC", "Segoe UI", sans-serif';
export const COLORS = [
  "#e03131",
  "#f76707",
  "#fcc419",
  "#37b24d",
  "#15aabf",
  "#1c7ed6",
  "#9775fa",
  "#f783ac",
  "#111111",
  "#ffffff",
];
/** 马赛克格子大小（冻结帧物理像素） */
export const MOSAIC_CELL = 12;
/** 工具栏与屏幕边缘 / 选区的间距 */
export const BAR_GAP = 8;

export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/* ---------- 文字度量（text 的 width 字段直接存字号 px） ---------- */

export const fontOf = (fs: number) => `${fs}px ${FONT_FAMILY}`;
export const lineHeightOf = (fs: number) => Math.round(fs * 1.3);

let measureCtx: CanvasRenderingContext2D | null = null;
export function measureText(text: string, fs: number) {
  if (!measureCtx) measureCtx = document.createElement("canvas").getContext("2d")!;
  measureCtx.font = fontOf(fs);
  const lines = text.split("\n");
  let w = 0;
  for (const l of lines) w = Math.max(w, measureCtx.measureText(l).width);
  const lh = lineHeightOf(fs);
  return { fs, lh, lines, w: Math.ceil(w), h: lines.length * lh };
}

/* ---------- 标注绘制（渲染画布与确认导出共用） ---------- */

export function strokePolyline(ctx: CanvasRenderingContext2D, pts: [number, number][], width: number, color: string) {
  if (pts.length < 2) return;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.lineWidth = width;
  ctx.strokeStyle = color;
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
  ctx.stroke();
}

/** 箭头两翼端点 */
export function arrowWings(s: Extract<Shape, { kind: "arrow" }>): [number, number][] {
  const a = Math.atan2(s.y2 - s.y1, s.x2 - s.x1);
  const hl = Math.max(Math.hypot(s.x2 - s.x1, s.y2 - s.y1) * 0.28, s.width * 3, 10);
  return [-0.45, 0.45].map((d) => [s.x2 - hl * Math.cos(a + d), s.y2 - hl * Math.sin(a + d)]);
}

export function paintShape(ctx: CanvasRenderingContext2D, s: PaintableShape) {
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  if (s.kind === "rect") {
    ctx.lineWidth = s.width;
    ctx.strokeStyle = s.color;
    ctx.strokeRect(s.x, s.y, s.w, s.h);
  } else if (s.kind === "ellipse") {
    ctx.lineWidth = s.width;
    ctx.strokeStyle = s.color;
    ctx.beginPath();
    ctx.ellipse(s.x + s.w / 2, s.y + s.h / 2, s.w / 2, s.h / 2, 0, 0, Math.PI * 2);
    ctx.stroke();
  } else if (s.kind === "arrow") {
    ctx.lineWidth = s.width;
    ctx.strokeStyle = s.color;
    ctx.beginPath();
    ctx.moveTo(s.x1, s.y1);
    ctx.lineTo(s.x2, s.y2);
    for (const [wx, wy] of arrowWings(s)) {
      ctx.moveTo(s.x2, s.y2);
      ctx.lineTo(wx, wy);
    }
    ctx.stroke();
  } else if (s.kind === "text") {
    const m = measureText(s.text, s.width);
    ctx.font = fontOf(m.fs);
    ctx.fillStyle = s.color;
    ctx.textBaseline = "middle";
    m.lines.forEach((l, i) => ctx.fillText(l, s.x, s.y + i * m.lh + m.lh / 2));
  } else {
    strokePolyline(ctx, s.pts, s.width, s.color);
  }
}

/**
 * 把标注画到 ctx（已 setTransform(kx, 0, 0, ky, 0, 0)）。
 * 马赛克：先在 mask 上描出全部笔画路径，再把冻结帧的像素化版本按 mask
 * 镂空贴回 —— 只对笔画覆盖处取像素化像素。帧参数 (cropX, cropY) 为选区
 * 左上角在冻结帧中的物理坐标，destW/destH 为选区逻辑尺寸。
 */
export function paintShapesTo(
  ctx: CanvasRenderingContext2D,
  shapes: Shape[],
  kx: number,
  ky: number,
  cropX: number,
  cropY: number,
  destW: number,
  destH: number,
  pixFull: HTMLCanvasElement | null,
  getMask: (w: number, h: number) => HTMLCanvasElement,
  getTmp: (w: number, h: number) => HTMLCanvasElement,
) {
  for (const s of shapes) {
    if (s.kind !== "mosaic") paintShape(ctx, s);
  }
  const mosaics = shapes.filter((s): s is Extract<Shape, { kind: "mosaic" }> => s.kind === "mosaic");
  if (!mosaics.length || !pixFull) return;
  const W = Math.max(1, Math.round(destW * kx));
  const H = Math.max(1, Math.round(destH * ky));
  // 裁剪源矩形需完全落在像素化帧内（round 可差 1px，钳制防越界）
  const sx = clamp(cropX, 0, pixFull.width - W);
  const sy = clamp(cropY, 0, pixFull.height - H);
  const mask = getMask(W, H);
  const tmp = getTmp(W, H);
  const mctx = mask.getContext("2d")!;
  mctx.globalCompositeOperation = "source-over";
  mctx.clearRect(0, 0, W, H);
  mctx.lineCap = "round";
  mctx.lineJoin = "round";
  mctx.strokeStyle = "#fff";
  for (const s of mosaics) {
    mctx.lineWidth = Math.max(1, s.width * kx);
    mctx.beginPath();
    mctx.moveTo(s.pts[0][0] * kx, s.pts[0][1] * ky);
    for (let i = 1; i < s.pts.length; i++) mctx.lineTo(s.pts[i][0] * kx, s.pts[i][1] * ky);
    mctx.stroke();
  }
  const tctx = tmp.getContext("2d")!;
  tctx.globalCompositeOperation = "source-over";
  tctx.clearRect(0, 0, W, H);
  tctx.drawImage(pixFull, sx, sy, W, H, 0, 0, W, H);
  // destination-in：保留 tmp 已有内容（像素化帧）在 mask 笔画形状内的部分。
  // 不能用 source-in —— 那会保留 mask 本身（白色笔画）而不是帧内容
  tctx.globalCompositeOperation = "destination-in";
  tctx.drawImage(mask, 0, 0);
  tctx.globalCompositeOperation = "source-over";
  ctx.drawImage(tmp, 0, 0, destW, destH);
}

export function draftToShape(d: Draft, color: string, width: number): Shape {
  if (d.kind === "arrow") {
    return { kind: "arrow", x1: d.x1, y1: d.y1, x2: d.x2, y2: d.y2, color, width };
  }
  if (d.kind === "brush") {
    return { kind: "brush", pts: d.pts, color, width };
  }
  if (d.kind === "mosaic") {
    return { kind: "mosaic", pts: d.pts, width };
  }
  // rect / ellipse：锚点 + 当前点 → 归一化矩形
  const x = Math.min(d.ax, d.x);
  const y = Math.min(d.ay, d.y);
  const w = Math.abs(d.x - d.ax);
  const h = Math.abs(d.y - d.ay);
  return d.kind === "rect"
    ? { kind: "rect", x, y, w, h, color, width }
    : { kind: "ellipse", x, y, w, h, color, width };
}

/** pointerup 时过滤误触：太小的图形 / 太短的路径不提交 */
export function draftValid(d: Draft): boolean {
  if (d.kind === "rect" || d.kind === "ellipse") {
    return Math.abs(d.x - d.ax) >= 2 && Math.abs(d.y - d.ay) >= 2;
  }
  if (d.kind === "arrow") {
    return Math.hypot(d.x2 - d.x1, d.y2 - d.y1) >= 3;
  }
  let len = 0;
  for (let i = 1; i < d.pts.length; i++) {
    len += Math.hypot(d.pts[i][0] - d.pts[i - 1][0], d.pts[i][1] - d.pts[i - 1][1]);
  }
  return d.pts.length >= 2 && len >= 2;
}

/* ---------- 标注选中：命中检测 / 包围盒 / 平移 ---------- */

export function distSeg(px: number, py: number, x1: number, y1: number, x2: number, y2: number) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  const t = len2 ? clamp(((px - x1) * dx + (py - y1) * dy) / len2, 0, 1) : 0;
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

export function hitShape(s: Shape, px: number, py: number): boolean {
  if (s.kind === "mosaic") return false;
  const tol = s.width / 2 + 5;
  if (s.kind === "rect") {
    const outer =
      px >= s.x - tol && px <= s.x + s.w + tol && py >= s.y - tol && py <= s.y + s.h + tol;
    const inner =
      px > s.x + tol && px < s.x + s.w - tol && py > s.y + tol && py < s.y + s.h - tol;
    return outer && !inner;
  }
  if (s.kind === "ellipse") {
    const cx = s.x + s.w / 2;
    const cy = s.y + s.h / 2;
    const inside = (a: number, b: number) =>
      a > 0 && b > 0 && ((px - cx) / a) ** 2 + ((py - cy) / b) ** 2 <= 1;
    return inside(s.w / 2 + tol, s.h / 2 + tol) && !inside(s.w / 2 - tol, s.h / 2 - tol);
  }
  if (s.kind === "arrow") {
    if (distSeg(px, py, s.x1, s.y1, s.x2, s.y2) <= tol) return true;
    return arrowWings(s).some(([wx, wy]) => distSeg(px, py, s.x2, s.y2, wx, wy) <= tol);
  }
  if (s.kind === "text") {
    const m = measureText(s.text, s.width);
    return px >= s.x - 4 && px <= s.x + m.w + 4 && py >= s.y - 4 && py <= s.y + m.h + 4;
  }
  const p = s.pts;
  if (p.length === 1) return Math.hypot(px - p[0][0], py - p[0][1]) <= tol;
  for (let i = 1; i < p.length; i++) {
    if (distSeg(px, py, p[i - 1][0], p[i - 1][1], p[i][0], p[i][1]) <= tol) return true;
  }
  return false;
}

/** 自顶向下（后画的在上）找命中的标注下标 */
export function hitTest(shapes: Shape[], px: number, py: number, skip: number | null = null): number {
  for (let i = shapes.length - 1; i >= 0; i--) {
    if (i !== skip && hitShape(shapes[i], px, py)) return i;
  }
  return -1;
}

export function shapeBox(s: Shape): Rect {
  if (s.kind === "rect" || s.kind === "ellipse") {
    const p = s.width / 2;
    return { x: s.x - p, y: s.y - p, w: s.w + s.width, h: s.h + s.width };
  }
  if (s.kind === "text") {
    const m = measureText(s.text, s.width);
    return { x: s.x, y: s.y, w: m.w, h: m.h };
  }
  const pts: [number, number][] =
    s.kind === "arrow" ? [[s.x1, s.y1], [s.x2, s.y2], ...arrowWings(s)] : s.pts;
  let l = Infinity;
  let t = Infinity;
  let r = -Infinity;
  let b = -Infinity;
  for (const [x, y] of pts) {
    l = Math.min(l, x);
    t = Math.min(t, y);
    r = Math.max(r, x);
    b = Math.max(b, y);
  }
  const p = s.width / 2;
  return { x: l - p, y: t - p, w: r - l + s.width, h: b - t + s.width };
}

export function moveShape(s: Shape, dx: number, dy: number): Shape {
  switch (s.kind) {
    case "rect":
    case "ellipse":
    case "text":
      return { ...s, x: s.x + dx, y: s.y + dy };
    case "arrow":
      return { ...s, x1: s.x1 + dx, y1: s.y1 + dy, x2: s.x2 + dx, y2: s.y2 + dy };
    default:
      return { ...s, pts: s.pts.map(([x, y]) => [x + dx, y + dy] as [number, number]) };
  }
}

/** 按手柄方向把包围盒拖成新包围盒（最小 MIN_BOX 边长） */
export function resizeRect(box: Rect, handle: Handle, x: number, y: number): Rect {
  const MIN_BOX = 6;
  let l = box.x;
  let r = box.x + box.w;
  let t = box.y;
  let b = box.y + box.h;
  if (handle.includes("w")) l = Math.min(x, r - MIN_BOX);
  if (handle.includes("e")) r = Math.max(x, l + MIN_BOX);
  if (handle.includes("n")) t = Math.min(y, b - MIN_BOX);
  if (handle.includes("s")) b = Math.max(y, t + MIN_BOX);
  return { x: l, y: t, w: r - l, h: b - t };
}

/** 把标注从原包围盒 startBox 等比映射到新包围盒 nb（几何坐标按比例迁移，线宽不变） */
export function resizeShapeTo(s: Shape, startBox: Rect, nb: Rect): Shape {
  if (s.kind === "text") return s; // 文字不给手柄，字号走属性面板
  const sx = startBox.w >= 1 ? nb.w / startBox.w : 1;
  const sy = startBox.h >= 1 ? nb.h / startBox.h : 1;
  if (s.kind === "rect" || s.kind === "ellipse") {
    return {
      ...s,
      x: nb.x + (s.x - startBox.x) * sx,
      y: nb.y + (s.y - startBox.y) * sy,
      w: Math.max(2, s.w * sx),
      h: Math.max(2, s.h * sy),
    };
  }
  // 箭头缩放两个端点（翼随端点重算），笔画类缩放全部路径点
  const pts: [number, number][] =
    s.kind === "arrow" ? [[s.x1, s.y1], [s.x2, s.y2]] : s.pts;
  const np = pts.map(
    ([px, py]) => [nb.x + (px - startBox.x) * sx, nb.y + (py - startBox.y) * sy] as [number, number],
  );
  if (s.kind === "arrow") {
    return { ...s, x1: np[0][0], y1: np[0][1], x2: np[1][0], y2: np[1][1] };
  }
  return { ...s, pts: np };
}

/** 把文字编辑结果并入标注列表（空文字 = 删除 / 不新增） */
export function applyEdit(shapes: Shape[], ed: TextEdit): Shape[] {
  const text = ed.text.replace(/\s+$/, "");
  const shape: Shape = { kind: "text", x: ed.x, y: ed.y, text, color: ed.color, width: ed.width };
  if (ed.idx !== null) {
    return text ? shapes.map((s, i) => (i === ed.idx ? shape : s)) : shapes.filter((_, i) => i !== ed.idx);
  }
  return text ? [...shapes, shape] : shapes;
}

/* ---------- 工具图标（16px 线性） ---------- */

export function Icon({ paths }: { paths: string[] }) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {paths.map((d, i) => (
        <path key={i} d={d} />
      ))}
    </svg>
  );
}

/** 等下一帧渲染；页面不可见时 rAF 可能不触发，100ms 超时兜底 */
export const nextFrame = () =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, 100);
    requestAnimationFrame(() => {
      clearTimeout(t);
      resolve();
    });
  });

export const ICONS: Record<Tool | "undo" | "redo", string[]> = {
  undo: ["M7 3 3 7l4 4", "M3 7h6a4 4 0 0 1 4 4v2"],
  redo: ["M9 3l4 4-4 4", "M13 7H7a4 4 0 0 0-4 4v2"],
  rect: ["M2.5 3.5H13.5V12.5H2.5Z"],
  ellipse: ["M2.5 8a5.5 4.5 0 1 0 11 0a5.5 4.5 0 1 0 -11 0"],
  arrow: ["M3 13L13 3", "M13 3H7.8", "M13 3V8.2"],
  brush: ["M11.6 2.3a1.8 1.8 0 0 1 2.1 2.1L5.6 12.5 2.5 13.5 3.5 10.4Z"],
  text: ["M3 3.5H13", "M8 3.5V13", "M6 13H10"],
  mosaic: ["M2.5 2.5H7V7H2.5Z", "M9 2.5H13.5V7H9Z", "M2.5 9H7V13.5H2.5Z", "M9 9H13.5V13.5H9Z"],
};

export const ICONS_DOWNLOAD = ["M8 2.5V10", "M4.5 6.8 8 10.3l3.5-3.5", "M3 13.5H13"];

export const ICONS_DELETE = ["M3 4.5H13", "M6.5 4.5V3H9.5V4.5", "M4.5 4.5 5.2 13H10.8L11.5 4.5"];

/** 整图像素化：缩小 MOSAIC_CELL 倍再无插值放大（马赛克取样源） */
export function buildPixelated(img: CanvasImageSource, nw: number, nh: number): HTMLCanvasElement {
  const sw = Math.max(1, Math.round(nw / MOSAIC_CELL));
  const sh = Math.max(1, Math.round(nh / MOSAIC_CELL));
  const small = newCanvas(sw, sh);
  small.getContext("2d")!.drawImage(img, 0, 0, sw, sh);
  const pix = newCanvas(nw, nh);
  const pctx = pix.getContext("2d")!;
  pctx.imageSmoothingEnabled = false;
  pctx.drawImage(small, 0, 0, nw, nh);
  return pix;
}

/** 新建指定尺寸的画布 */
export function newCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c;
}

/** 复用画布：尺寸不符时重建（实时重绘的马赛克管线用） */
export function reuseCanvas(ref: { current: HTMLCanvasElement | null }, w: number, h: number) {
  let c = ref.current;
  if (!c || c.width !== w || c.height !== h) {
    c = newCanvas(w, h);
    ref.current = c;
  }
  return c;
}

/* ---------- 标注状态（工具 / 历史 / 选中 / 文字编辑 / 属性） ---------- */

export function useAnnotations() {
  const [tool, setTool] = useState<Tool | null>(null);
  const [hist, setHist] = useState<History>({ past: [], cur: [], future: [] });
  const shapes = hist.cur;
  const [draft, setDraft] = useState<Draft | null>(null);
  const [brushSize, setBrushSize] = useState(SIZES[1]);
  const [brushColor, setBrushColor] = useState(COLORS[0]);
  // 文字工具的默认字号（独立于形状线宽档位）
  const [textSize, setTextSize] = useState(24);
  // 单独选中的标注下标
  const [picked, setPicked] = useState<number | null>(null);
  const [overShape, setOverShape] = useState(false);
  // 文字编辑（ref 镜像供 blur / 全局键盘等异步回调读取最新值）
  const [editing, setEditingState] = useState<TextEdit | null>(null);
  const editRef = useRef<TextEdit | null>(null);
  const setEditing = useCallback((v: TextEdit | null) => {
    editRef.current = v;
    setEditingState(v);
  }, []);
  const textRef = useRef<HTMLTextAreaElement | null>(null);
  // 输入法组合进行中（composition 内不提交 / 不卸载输入框，避免打断 IME）
  const composingRef = useRef(false);

  /** 产生一条历史记录的修改 */
  const commit = useCallback((fn: (s: Shape[]) => Shape[]) => {
    setHist((h) => {
      const next = fn(h.cur);
      return next === h.cur ? h : { past: [...h.past, h.cur], cur: next, future: [] };
    });
  }, []);

  const commitText = useCallback(() => {
    const ed = editRef.current;
    if (!ed) return;
    setEditing(null);
    commit((s) => {
      if (ed.idx !== null) {
        const old = s[ed.idx];
        if (
          old?.kind === "text" &&
          old.text === ed.text.replace(/\s+$/, "") &&
          old.color === ed.color &&
          old.width === ed.width
        ) {
          return s; // 未改动不记历史
        }
      }
      return applyEdit(s, ed);
    });
  }, [commit, setEditing]);

  const cancelText = useCallback(() => setEditing(null), [setEditing]);

  // 文字输入框出现后聚焦，光标落到末尾
  useEffect(() => {
    if (!editing) return;
    const id = requestAnimationFrame(() => {
      const el = textRef.current;
      if (!el || document.activeElement === el) return;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    });
    return () => cancelAnimationFrame(id);
  }, [editing]);

  const startEditText = (idx: number) => {
    const s = shapes[idx];
    if (s?.kind !== "text") return;
    setPicked(null);
    setEditing({ x: s.x, y: s.y, text: s.text, color: s.color, width: s.width, idx });
  };

  const undoFn = useCallback(() => {
    if (editRef.current) return cancelText();
    setPicked(null);
    setHist((h) =>
      h.past.length
        ? { past: h.past.slice(0, -1), cur: h.past[h.past.length - 1], future: [h.cur, ...h.future] }
        : h,
    );
  }, [cancelText]);

  const redoFn = useCallback(() => {
    if (editRef.current) return cancelText();
    setPicked(null);
    setHist((h) =>
      h.future.length ? { past: [...h.past, h.cur], cur: h.future[0], future: h.future.slice(1) } : h,
    );
  }, [cancelText]);

  const clearAnnot = useCallback(() => {
    setHist({ past: [], cur: [], future: [] });
    setDraft(null);
    setPicked(null);
    setEditing(null);
  }, [setEditing]);

  const deletePicked = useCallback(() => {
    if (picked === null) return;
    const idx = picked;
    setPicked(null);
    commit((s) => s.filter((_, i) => i !== idx));
  }, [picked, commit]);

  // 属性面板目标（选中标注 > 编辑中文字 > 当前工具）；text 的 width 字段直接存字号，其余存线宽档位
  const pickedShape = picked !== null ? shapes[picked] : undefined;
  const target: { kind: Shape["kind"]; color?: string; width: number } | null = pickedShape
    ? {
        kind: pickedShape.kind,
        color: pickedShape.kind === "mosaic" ? undefined : pickedShape.color,
        width: pickedShape.width,
      }
    : editing
      ? { kind: "text", color: editing.color, width: editing.width }
      : tool
        ? tool === "text"
          ? { kind: "text", color: brushColor, width: textSize }
          : { kind: tool, color: tool === "mosaic" ? undefined : brushColor, width: brushSize }
        : null;

  const applyProp = (p: { color?: string; width?: number }) => {
    if (picked !== null && pickedShape) {
      const idx = picked;
      commit((s) =>
        s.map((sh, i) => {
          if (i !== idx) return sh;
          if (sh.kind === "mosaic") return p.width ? { ...sh, width: p.width } : sh;
          return { ...sh, ...p };
        }),
      );
      return;
    }
    if (editRef.current) {
      setEditing({ ...editRef.current, ...p });
      return;
    }
    if (p.color) setBrushColor(p.color);
    if (p.width) {
      if (target?.kind === "text") setTextSize(p.width);
      else setBrushSize(p.width);
    }
  };

  const chooseTool = (tl: Tool) => {
    commitText();
    setPicked(null);
    setTool((cur) => (cur === tl ? null : tl));
  };

  return {
    tool,
    hist,
    setHist,
    shapes,
    draft,
    setDraft,
    brushSize,
    brushColor,
    textSize,
    picked,
    setPicked,
    overShape,
    setOverShape,
    editing,
    setEditing,
    editRef,
    textRef,
    composingRef,
    commit,
    commitText,
    cancelText,
    startEditText,
    undoFn,
    redoFn,
    clearAnnot,
    deletePicked,
    pickedShape,
    target,
    applyProp,
    chooseTool,
  };
}

export type Annotations = ReturnType<typeof useAnnotations>;

/** 选中标注的缩放手柄按下：返回 shape-resize 模式（不是手柄返回 null） */
export function annotHandleDown(a: Annotations, el: HTMLElement): DragMode | null {
  const shandle = el.dataset.shandle as Handle | undefined;
  const { picked, shapes } = a;
  if (!shandle || picked === null || !shapes[picked] || shapes[picked].kind === "text") return null;
  return {
    kind: "shape-resize",
    handle: shandle,
    idx: picked,
    start: shapes,
    startBox: shapeBox(shapes[picked]),
    moved: false,
  };
}

/** 标注区内按下（未命中手柄）：命中已画标注则选中并可拖动，文字工具开输入框，其它工具开始绘制。
 *  (lx, ly) 为标注区局部坐标，(w, h) 为标注区尺寸。返回拖动模式（null = 无拖动） */
export function annotPointerDown(
  a: Annotations,
  lx: number,
  ly: number,
  w: number,
  h: number,
  clientX: number,
  clientY: number,
  preventDefault: () => void,
): DragMode | null {
  const hit = hitTest(a.shapes, lx, ly);
  if (hit >= 0) {
    a.setPicked(hit);
    return { kind: "shape", idx: hit, sx: clientX, sy: clientY, start: a.shapes, moved: false };
  }
  a.setPicked(null);
  if (a.tool === "text") {
    // 阻止默认行为，避免 mousedown 抢走新输入框的焦点
    preventDefault();
    a.setEditing({
      x: clamp(lx, 0, w),
      y: clamp(ly - lineHeightOf(a.textSize) / 2, 0, h),
      text: "",
      color: a.brushColor,
      width: a.textSize,
      idx: null,
    });
    return null;
  }
  if (!a.tool) return null;
  const x = clamp(lx, 0, w);
  const y = clamp(ly, 0, h);
  const p: [number, number] = [x, y];
  if (a.tool === "rect") a.setDraft({ kind: "rect", ax: x, ay: y, x, y });
  else if (a.tool === "ellipse") a.setDraft({ kind: "ellipse", ax: x, ay: y, x, y });
  else if (a.tool === "arrow") a.setDraft({ kind: "arrow", x1: x, y1: y, x2: x, y2: y });
  else if (a.tool === "brush") a.setDraft({ kind: "brush", pts: [p] });
  else a.setDraft({ kind: "mosaic", pts: [p] });
  return { kind: "draw" };
}

/** 标注拖动（移动 / 缩放 / 绘制）中的指针移动。(dx, dy) 为相对按下点的逻辑位移，
 *  (lx, ly) 为当前点（已钳到标注区内的局部坐标）。返回是否已处理 */
export function annotPointerMove(a: Annotations, m: DragMode, dx: number, dy: number, lx: number, ly: number) {
  if (m.kind === "shape") {
    if (!m.moved && Math.abs(dx) + Math.abs(dy) < 2) return true;
    m.moved = true;
    a.setHist((h) => ({ ...h, cur: m.start.map((s, i) => (i === m.idx ? moveShape(s, dx, dy) : s)) }));
    return true;
  }
  if (m.kind === "shape-resize") {
    const s0 = m.start[m.idx];
    if (!s0 || s0.kind === "text") return true;
    m.moved = true;
    const next = resizeShapeTo(s0, m.startBox, resizeRect(m.startBox, m.handle, lx, ly));
    a.setHist((h) => ({ ...h, cur: m.start.map((s, i) => (i === m.idx ? next : s)) }));
    return true;
  }
  if (m.kind === "draw") {
    a.setDraft((d) => {
      if (!d) return d;
      if (d.kind === "rect" || d.kind === "ellipse") return { ...d, x: lx, y: ly };
      if (d.kind === "arrow") return { ...d, x2: lx, y2: ly };
      return { ...d, pts: [...d.pts, [lx, ly] as [number, number]] };
    });
    return true;
  }
  return false;
}

/** 标注拖动结束：记历史 / 提交草稿。返回是否已处理 */
export function annotPointerUp(a: Annotations, m: DragMode | null) {
  if (m?.kind === "shape" || m?.kind === "shape-resize") {
    // 拖动结束：以拖动前快照记一条历史
    if (m.moved) a.setHist((h) => ({ past: [...h.past, m.start], cur: h.cur, future: [] }));
    return true;
  }
  if (m?.kind === "draw") {
    const d = a.draft;
    if (d && draftValid(d)) {
      const shape = draftToShape(d, a.brushColor, a.brushSize);
      a.commit((s) => [...s, shape]);
    }
    a.setDraft(null);
    return true;
  }
  return false;
}

/** 选中标注的虚线框 + 缩放手柄、文字输入框（ox / oy 为标注区左上角在定位容器中的位置） */
export function AnnotLayer({ a, ox, oy, dragging }: { a: Annotations; ox: number; oy: number; dragging: boolean }) {
  const { pickedShape, editing } = a;
  const pickBox = pickedShape && !editing ? shapeBox(pickedShape) : null;
  const editMetrics = editing ? measureText(editing.text || " ", editing.width) : null;
  return (
    <>
      {pickBox && (
        <div
          className="ss-pick"
          style={{ left: ox + pickBox.x - 4, top: oy + pickBox.y - 4, width: pickBox.w + 8, height: pickBox.h + 8 }}
        />
      )}
      {/* 选中标注的缩放手柄（文字用属性面板改字号，不给手柄） */}
      {pickBox &&
        pickedShape &&
        pickedShape.kind !== "text" &&
        !dragging &&
        HANDLES.map((h) => (
          <span
            key={h}
            className="ss-shandle"
            data-shandle={h}
            style={{
              left: ox + pickBox.x + pickBox.w * (h.includes("e") ? 1 : h.includes("w") ? 0 : 0.5),
              top: oy + pickBox.y + pickBox.h * (h.includes("s") ? 1 : h.includes("n") ? 0 : 0.5),
            }}
          />
        ))}
      {editing && editMetrics && (
        <textarea
          ref={a.textRef}
          className="ss-text-edit"
          value={editing.text}
          spellCheck={false}
          wrap="off"
          style={{
            left: ox + editing.x - 3,
            top: oy + editing.y - 3,
            width: Math.max(editMetrics.w, editMetrics.fs) + 4,
            height: editMetrics.h,
            font: fontOf(editMetrics.fs),
            lineHeight: `${editMetrics.lh}px`,
            color: editing.color,
          }}
          onChange={(e) => a.setEditing({ ...editing, text: e.target.value })}
          onCompositionStart={() => {
            a.composingRef.current = true;
          }}
          onCompositionEnd={(e) => {
            a.composingRef.current = false;
            if (a.editRef.current) {
              a.setEditing({ ...a.editRef.current, text: (e.target as HTMLTextAreaElement).value });
            }
          }}
          onBlur={a.commitText}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Escape") {
              e.preventDefault();
              a.cancelText();
            } else if (
              e.key === "Enter" &&
              !e.shiftKey &&
              !e.nativeEvent.isComposing &&
              // Safari/WKWebView：输入法回车上屏时 compositionend 先于该 keydown 触发，
              // isComposing 已是 false，只能靠 keyCode 229 识别（否则上屏即提交文字）
              e.nativeEvent.keyCode !== 229
            ) {
              e.preventDefault();
              a.commitText();
            }
          }}
        />
      )}
    </>
  );
}

/** 标注工具栏：主栏（撤回 / 前进 / 工具 / 取消 / 确认）+ 下方属性面板（粗细 / 字号 / 颜色 / 删除） */
export function AnnotToolbar({
  a,
  onCancel,
  onConfirm,
  confirmLabel,
  leading,
  onDownload,
}: {
  a: Annotations;
  onCancel: () => void;
  onConfirm: () => void;
  confirmLabel: string;
  /** 主栏最左侧的额外按钮（查看窗口的放大 / 缩小），其后自动加分隔线 */
  leading?: ReactNode;
  /** 提供时在取消按钮前显示「下载」按钮 */
  onDownload?: () => void;
}) {
  const { t } = useTranslation();
  const { target, tool, hist, editing, pickedShape, applyProp } = a;
  return (
    <>
      <div className="ss-bar">
        {leading && (
          <>
            {leading}
            <span className="ss-sep" />
          </>
        )}
        <button
          className="ss-tool"
          title={t("screenshot.undo")}
          disabled={!hist.past.length && !editing}
          onClick={a.undoFn}
        >
          <Icon paths={ICONS.undo} />
        </button>
        <button className="ss-tool" title={t("screenshot.redo")} disabled={!hist.future.length} onClick={a.redoFn}>
          <Icon paths={ICONS.redo} />
        </button>
        <span className="ss-sep" />
        {TOOLS.map((tl) => (
          <button
            key={tl}
            className={`ss-tool${tool === tl ? " active" : ""}`}
            title={t(`screenshot.${tl}`)}
            onClick={() => a.chooseTool(tl)}
          >
            <Icon paths={ICONS[tl]} />
          </button>
        ))}
        <span className="ss-sep" />
        {onDownload && (
          <button className="ss-tool" title={t("screenshot.download")} onClick={onDownload}>
            <Icon paths={ICONS_DOWNLOAD} />
          </button>
        )}
        <button className="tp-btn" onClick={onCancel}>
          {t("screenshot.cancel")}
        </button>
        <button className="tp-btn primary" onClick={onConfirm}>
          {confirmLabel}
        </button>
      </div>
      {target && (
        <div className="ss-bar ss-props">
          {(target.kind === "text" ? TEXT_SIZES : SIZES).map((s) => (
            <button
              key={s}
              className={`ss-size-dot${target.width === s ? " active" : ""}`}
              title={target.kind === "text" ? `${s}px` : `${s}`}
              onClick={() => applyProp({ width: s })}
            >
              {target.kind === "text" ? (
                <svg
                  width={T_ICON[s]}
                  height={T_ICON[s]}
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                >
                  <path d="M3 3.5H13" />
                  <path d="M8 3.5V12.5" />
                </svg>
              ) : (
                <span style={{ width: SIZE_DOTS[s], height: SIZE_DOTS[s] }} />
              )}
            </button>
          ))}
          {target.kind === "text" && (
            <select
              className="ss-font-select"
              value={target.width}
              title={t("screenshot.fontSize")}
              // 不让工具栏的 onMouseDown preventDefault 拦下，select 才能展开
              onMouseDown={(e) => e.stopPropagation()}
              onChange={(e) => applyProp({ width: Number(e.target.value) })}
            >
              {(FONT_CHOICES.includes(target.width) ? FONT_CHOICES : [target.width, ...FONT_CHOICES]).map((fs) => (
                <option key={fs} value={fs}>
                  {fs}px
                </option>
              ))}
            </select>
          )}
          {target.color !== undefined && (
            <>
              <span className="ss-sep" />
              {COLORS.map((c) => (
                <button
                  key={c}
                  className={`ss-color${target.color === c ? " active" : ""}`}
                  style={{ background: c }}
                  title={c}
                  onClick={() => applyProp({ color: c })}
                />
              ))}
            </>
          )}
          {pickedShape && (
            <>
              <span className="ss-sep" />
              <button className="ss-tool" title={t("screenshot.delete")} onClick={a.deletePicked}>
                <Icon paths={ICONS_DELETE} />
              </button>
            </>
          )}
        </div>
      )}
    </>
  );
}
