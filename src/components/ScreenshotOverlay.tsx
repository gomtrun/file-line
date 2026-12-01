import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { api } from "../api";

/**
 * 区域截图窗口（点击绳上相机卡片打开，铺满光标所在显示器）。
 * 背景是打开前抓好的整屏冻结帧；按住鼠标拖拽框选，选区内可拖动平移、
 * 四角 / 四边手柄可调整。选中后可用底部工具栏标注：矩形 / 椭圆 / 箭头 /
 * 画笔 / 文字 / 马赛克，粗细与颜色面板出现在工具栏下方（贴底时整体上移）。
 * 单击已画的标注可单独选中（虚线框），拖动平移，在属性面板改颜色 / 粗细
 * （文字为字号），Delete 删除，双击文字重新编辑。最左侧为撤回 / 前进
 * （Ctrl+Z / Ctrl+Y，Ctrl+Shift+Z 同前进）。双击选区 / Enter / 「挂到绳上」
 * 确认（标注层以与裁剪区同尺寸的透明 PNG 一并交给后端叠加），
 * Esc / 右键 / 「取消」放弃（有选中标注时 Esc 先取消选中；有选区时右键先清除选区）。
 */

type Rect = { x: number; y: number; w: number; h: number };
type Handle = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";
type Tool = "rect" | "ellipse" | "arrow" | "brush" | "text" | "mosaic";

/** 已提交的标注（选区局部逻辑坐标，随选区一起移动） */
type Shape =
  | { kind: "rect"; x: number; y: number; w: number; h: number; color: string; width: number }
  | { kind: "ellipse"; x: number; y: number; w: number; h: number; color: string; width: number }
  | { kind: "arrow"; x1: number; y1: number; x2: number; y2: number; color: string; width: number }
  | { kind: "brush"; pts: [number, number][]; color: string; width: number }
  | { kind: "text"; x: number; y: number; text: string; color: string; width: number }
  | { kind: "mosaic"; pts: [number, number][]; width: number };

type DragMode =
  | { kind: "new"; ax: number; ay: number }
  | { kind: "move"; dx: number; dy: number }
  | { kind: "resize"; handle: Handle; start: Rect }
  | { kind: "draw" }
  | { kind: "shape"; idx: number; sx: number; sy: number; start: Shape[]; moved: boolean }
  | { kind: "shape-resize"; handle: Handle; idx: number; start: Shape[]; startBox: Rect; moved: boolean };

/** 正在绘制的标注（pointerup 时校验后转为 Shape） */
type Draft =
  | { kind: "rect"; ax: number; ay: number; x: number; y: number }
  | { kind: "ellipse"; ax: number; ay: number; x: number; y: number }
  | { kind: "arrow"; x1: number; y1: number; x2: number; y2: number }
  | { kind: "brush"; pts: [number, number][] }
  | { kind: "mosaic"; pts: [number, number][] };

/** 正在编辑的文字（idx 为被重新编辑的已有文字下标） */
type TextEdit = { x: number; y: number; text: string; color: string; width: number; idx: number | null };

/** 撤回 / 前进历史：整组快照 */
type History = { past: Shape[][]; cur: Shape[]; future: Shape[][] };

/** 非马赛克标注（直接描边绘制，可改颜色） */
type PaintableShape = Exclude<Shape, { kind: "mosaic" }>;

/** 有效选区最小边长（逻辑像素），小于此视为单击 */
const MIN_PX = 4;
const HANDLES: Handle[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];
const TOOLS: Tool[] = ["rect", "ellipse", "arrow", "brush", "text", "mosaic"];
/** 形状 / 画笔线宽（逻辑像素）三档；文字按档位映射字号 */
const SIZES = [3, 6, 12];
const SIZE_DOTS: Record<number, number> = { 3: 5, 6: 9, 12: 13 };
/** 文字快速档位（T 图标快选）对应的字号 */
const TEXT_SIZES = [16, 24, 36];
/** T 图标尺寸（随档位变大） */
const T_ICON: Record<number, number> = { 16: 11, 24: 14, 36: 18 };
/** 字号下拉的常用跨度（12~128） */
const FONT_CHOICES = [12, 14, 16, 18, 20, 24, 28, 32, 36, 40, 48, 56, 64, 80, 96, 128];
const FONT_FAMILY = '"Microsoft YaHei", "PingFang SC", "Segoe UI", sans-serif';
const COLORS = [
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
const MOSAIC_CELL = 12;
/** 工具栏与屏幕边缘 / 选区的间距 */
const BAR_GAP = 8;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/* ---------- 文字度量（text 的 width 字段直接存字号 px） ---------- */

const fontOf = (fs: number) => `${fs}px ${FONT_FAMILY}`;
const lineHeightOf = (fs: number) => Math.round(fs * 1.3);

let measureCtx: CanvasRenderingContext2D | null = null;
function measureText(text: string, fs: number) {
  if (!measureCtx) measureCtx = document.createElement("canvas").getContext("2d")!;
  measureCtx.font = fontOf(fs);
  const lines = text.split("\n");
  let w = 0;
  for (const l of lines) w = Math.max(w, measureCtx.measureText(l).width);
  const lh = lineHeightOf(fs);
  return { fs, lh, lines, w: Math.ceil(w), h: lines.length * lh };
}

/* ---------- 标注绘制（渲染画布与确认导出共用） ---------- */

function strokePolyline(ctx: CanvasRenderingContext2D, pts: [number, number][], width: number, color: string) {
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
function arrowWings(s: Extract<Shape, { kind: "arrow" }>): [number, number][] {
  const a = Math.atan2(s.y2 - s.y1, s.x2 - s.x1);
  const hl = Math.max(Math.hypot(s.x2 - s.x1, s.y2 - s.y1) * 0.28, s.width * 3, 10);
  return [-0.45, 0.45].map((d) => [s.x2 - hl * Math.cos(a + d), s.y2 - hl * Math.sin(a + d)]);
}

function paintShape(ctx: CanvasRenderingContext2D, s: PaintableShape) {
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
function paintShapesTo(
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

function draftToShape(d: Draft, color: string, width: number): Shape {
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
function draftValid(d: Draft): boolean {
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

function distSeg(px: number, py: number, x1: number, y1: number, x2: number, y2: number) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  const t = len2 ? clamp(((px - x1) * dx + (py - y1) * dy) / len2, 0, 1) : 0;
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function hitShape(s: Shape, px: number, py: number): boolean {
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
function hitTest(shapes: Shape[], px: number, py: number, skip: number | null = null): number {
  for (let i = shapes.length - 1; i >= 0; i--) {
    if (i !== skip && hitShape(shapes[i], px, py)) return i;
  }
  return -1;
}

function shapeBox(s: Shape): Rect {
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

function moveShape(s: Shape, dx: number, dy: number): Shape {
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
function resizeRect(box: Rect, handle: Handle, x: number, y: number): Rect {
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
function resizeShapeTo(s: Shape, startBox: Rect, nb: Rect): Shape {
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
function applyEdit(shapes: Shape[], ed: TextEdit): Shape[] {
  const text = ed.text.replace(/\s+$/, "");
  const shape: Shape = { kind: "text", x: ed.x, y: ed.y, text, color: ed.color, width: ed.width };
  if (ed.idx !== null) {
    return text ? shapes.map((s, i) => (i === ed.idx ? shape : s)) : shapes.filter((_, i) => i !== ed.idx);
  }
  return text ? [...shapes, shape] : shapes;
}

/* ---------- 工具图标（16px 线性） ---------- */

function Icon({ paths }: { paths: string[] }) {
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
const nextFrame = () =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, 100);
    requestAnimationFrame(() => {
      clearTimeout(t);
      resolve();
    });
  });

const ICONS: Record<Tool | "undo" | "redo", string[]> = {
  undo: ["M7 3 3 7l4 4", "M3 7h6a4 4 0 0 1 4 4v2"],
  redo: ["M9 3l4 4-4 4", "M13 7H7a4 4 0 0 0-4 4v2"],
  rect: ["M2.5 3.5H13.5V12.5H2.5Z"],
  ellipse: ["M2.5 8a5.5 4.5 0 1 0 11 0a5.5 4.5 0 1 0 -11 0"],
  arrow: ["M3 13L13 3", "M13 3H7.8", "M13 3V8.2"],
  brush: ["M11.6 2.3a1.8 1.8 0 0 1 2.1 2.1L5.6 12.5 2.5 13.5 3.5 10.4Z"],
  text: ["M3 3.5H13", "M8 3.5V13", "M6 13H10"],
  mosaic: ["M2.5 2.5H7V7H2.5Z", "M9 2.5H13.5V7H9Z", "M2.5 9H7V13.5H2.5Z", "M9 9H13.5V13.5H9Z"],
};

/**
 * 截图窗口常驻（启动预热、平时隐藏）：每次截图是一次「会话」。
 * 后端帧就绪发 `screenshot-frame` → 取帧挂载一次全新的会话组件（状态天然清零）；
 * 结束时后端发 `screenshot-reset` 并隐藏窗口 → 卸载会话，释放帧图与画布。
 */
export default function ScreenshotOverlay() {
  const [session, setSession] = useState<{ id: number; frame: ArrayBuffer } | null>(null);
  useEffect(() => {
    let disposed = false;
    // 每次 reset 递增：丢弃会话结束后才返回的过期取帧结果
    let gen = 0;
    let pending = false;
    let nextId = 0;
    const fetchFrame = async () => {
      if (pending) return;
      pending = true;
      const g = gen;
      try {
        const frame = await api.screenshotImage();
        if (disposed || g !== gen) return;
        (window as any).__shotLog?.(`frame bytes=${frame.byteLength}`);
        // 已有会话时不重复挂载（同一帧的重复事件）
        setSession((cur) => cur ?? { id: ++nextId, frame });
      } catch {
        /* 无帧：预热时页面刚载入，正常 */
      } finally {
        pending = false;
      }
    };
    const win = getCurrentWindow();
    const offs = [
      win.listen("screenshot-frame", () => void fetchFrame()),
      win.listen("screenshot-reset", () => {
        gen++;
        setSession(null);
      }),
    ];
    // 窗口是按需现建的（预热未完成）：帧早已就绪、事件可能先于监听到达，主动取一次
    void fetchFrame();
    return () => {
      disposed = true;
      for (const p of offs) void p.then((off) => off());
    };
  }, []);
  return session ? <ScreenshotSession key={session.id} frame={session.frame} /> : null;
}

function ScreenshotSession({ frame }: { frame: ArrayBuffer }) {
  const { t } = useTranslation();
  // 冻结帧 Blob URL（会话挂载即有，卸载时释放）
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    const url = URL.createObjectURL(new Blob([frame], { type: "image/jpeg" }));
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [frame]);
  // 窗口已显示（运行时异常兜底据此判断是否打断用户）
  const shownRef = useRef(false);
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const [sel, setSel] = useState<Rect | null>(null);
  const [dragging, setDragging] = useState(false);
  const modeRef = useRef<DragMode | null>(null);

  // ---------- 标注状态 ----------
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

  // 整帧像素化版（马赛克取样），帧加载完成时构建
  const pixRef = useRef<HTMLCanvasElement | null>(null);
  // 标注层与马赛克管线的复用画布
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const maskRef = useRef<HTMLCanvasElement | null>(null);
  const tmpRef = useRef<HTMLCanvasElement | null>(null);

  /** 产生一条历史记录的修改 */
  const commit = useCallback((fn: (s: Shape[]) => Shape[]) => {
    setHist((h) => {
      const next = fn(h.cur);
      return next === h.cur ? h : { past: [...h.past, h.cur], cur: next, future: [] };
    });
  }, []);

  // 运行时异常兜底：窗口还没显示出来就出错时直接关窗，不留隐藏残留
  useEffect(() => {
    const onErr = () => {
      if (shownRef.current) return; // 窗口已显示：不打断用户
      void api.screenshotCancel();
    };
    window.addEventListener("error", onErr);
    window.addEventListener("unhandledrejection", onErr);
    return () => {
      window.removeEventListener("error", onErr);
      window.removeEventListener("unhandledrejection", onErr);
    };
  }, []);

  // 帧图解码完成：先显示窗口（冻结帧 + 框选交互立即可用），
  // 马赛克取样源（两次整帧绘制）等显示后再空闲构建
  const onLoad = (e: React.SyntheticEvent<HTMLImageElement>) => {
    const img = e.currentTarget;
    const nw = img.naturalWidth;
    const nh = img.naturalHeight;
    setNatural({ w: nw, h: nh });
    (window as any).__shotLog?.(`img loaded ${nw}x${nh}, showing`);
    void revealWindow().then(() => {
      shownRef.current = true;
      requestAnimationFrame(() => (window as any).__shotLog?.("first frame painted"));
      setTimeout(() => buildPix(img, nw, nh), 0);
    });
  };

  // 显示窗口且保证首个可见画面就是本次的新帧（不露出上一次会话的残留）。
  // - 页面可见（Windows：隐藏窗口里 WebView2 仍在渲染）：等一帧提交新帧再显示
  // - 页面不可见（macOS：隐藏窗口里 WKWebView 暂停渲染、rAF 不触发）：
  //   后端先全透明显示 → 页面恢复渲染，等两帧画好新帧 → 再恢复不透明
  const revealWindow = async () => {
    if (document.visibilityState === "visible") {
      await nextFrame();
      await api.screenshotShow();
    } else {
      await api.screenshotShow();
      await nextFrame();
      await nextFrame();
    }
    await api.screenshotReveal();
  };

  // 整帧像素化：缩小 MOSAIC_CELL 倍再无插值放大（马赛克取样源）
  const buildPix = (img: HTMLImageElement, nw: number, nh: number) => {
    const sw = Math.max(1, Math.round(nw / MOSAIC_CELL));
    const sh = Math.max(1, Math.round(nh / MOSAIC_CELL));
    const small = document.createElement("canvas");
    small.width = sw;
    small.height = sh;
    small.getContext("2d")!.drawImage(img, 0, 0, sw, sh);
    const pix = document.createElement("canvas");
    pix.width = nw;
    pix.height = nh;
    const pctx = pix.getContext("2d")!;
    pctx.imageSmoothingEnabled = false;
    pctx.drawImage(small, 0, 0, nw, nh);
    pixRef.current = pix;
  };

  // ---------- 标注层重绘（选区 / 标注 / 草稿变化时全量重画） ----------
  useEffect(() => {
    const cv = canvasRef.current;
    if (!sel || !hasSelRect(sel) || !cv) return;
    const kx = natural ? natural.w / window.innerWidth : window.devicePixelRatio;
    const ky = natural ? natural.h / window.innerHeight : window.devicePixelRatio;
    const W = Math.max(1, Math.round(sel.w * kx));
    const H = Math.max(1, Math.round(sel.h * ky));
    cv.width = W;
    cv.height = H;
    const ctx = cv.getContext("2d")!;
    ctx.setTransform(kx, 0, 0, ky, 0, 0);
    // 正在重新编辑的文字由输入框显示，画布上先隐藏
    let all = editing?.idx != null ? shapes.filter((_, i) => i !== editing.idx) : shapes;
    if (draft) all = [...all, draftToShape(draft, brushColor, brushSize)];
    paintShapesTo(
      ctx,
      all,
      kx,
      ky,
      Math.round(sel.x * kx),
      Math.round(sel.y * ky),
      sel.w,
      sel.h,
      pixRef.current,
      (w, h) => {
        let c = maskRef.current;
        if (!c || c.width !== w || c.height !== h) {
          c = document.createElement("canvas");
          c.width = w;
          c.height = h;
          maskRef.current = c;
        }
        return c;
      },
      (w, h) => {
        let c = tmpRef.current;
        if (!c || c.width !== w || c.height !== h) {
          c = document.createElement("canvas");
          c.width = w;
          c.height = h;
          tmpRef.current = c;
        }
        return c;
      },
    );
  }, [sel, shapes, draft, natural, brushColor, brushSize, editing]);

  const cancel = useCallback(() => void api.screenshotCancel(), []);

  // ---------- 文字编辑 ----------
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

  // 确认：导出标注层（透明 PNG → base64）随坐标一并交给后端叠加
  const confirm = useCallback(async () => {
    if (!sel || !natural || sel.w < MIN_PX || sel.h < MIN_PX) return;
    // 未提交的文字一并带上
    const finalShapes = editRef.current ? applyEdit(shapes, editRef.current) : shapes;
    // 逻辑坐标 → 冻结帧原始像素（图片铺满窗口，按比例换算，兼容任意缩放）
    const kx = natural.w / window.innerWidth;
    const ky = natural.h / window.innerHeight;
    let annot: string | undefined;
    if (finalShapes.length && pixRef.current) {
      const cv = document.createElement("canvas");
      cv.width = Math.max(1, Math.round(sel.w * kx));
      cv.height = Math.max(1, Math.round(sel.h * ky));
      const ctx = cv.getContext("2d")!;
      ctx.setTransform(kx, 0, 0, ky, 0, 0);
      paintShapesTo(
        ctx,
        finalShapes,
        kx,
        ky,
        Math.round(sel.x * kx),
        Math.round(sel.y * ky),
        sel.w,
        sel.h,
        pixRef.current,
        (w, h) => {
          const c = document.createElement("canvas");
          c.width = w;
          c.height = h;
          return c;
        },
        (w, h) => {
          const c = document.createElement("canvas");
          c.width = w;
          c.height = h;
          return c;
        },
      );
      const blob = await new Promise<Blob | null>((res) => cv.toBlob(res, "image/png"));
      if (blob) {
        const buf = new Uint8Array(await blob.arrayBuffer());
        let bin = "";
        for (let i = 0; i < buf.length; i += 0x8000) {
          bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
        }
        annot = btoa(bin);
      }
    }
    void api.screenshotConfirm(
      Math.round(sel.x * kx),
      Math.round(sel.y * ky),
      Math.max(1, Math.round(sel.w * kx)),
      Math.max(1, Math.round(sel.h * ky)),
      annot,
    );
  }, [sel, natural, shapes]);

  // ---------- 撤回 / 前进 ----------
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
      h.future.length
        ? { past: [...h.past, h.cur], cur: h.future[0], future: h.future.slice(1) }
        : h,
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

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (editRef.current) return; // 文字输入框自行处理按键
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) redoFn();
        else undoFn();
      } else if (mod && e.key.toLowerCase() === "y") {
        e.preventDefault();
        redoFn();
      } else if ((e.key === "Delete" || e.key === "Backspace") && picked !== null) {
        e.preventDefault();
        deletePicked();
      } else if (e.key === "Escape") {
        if (picked !== null) setPicked(null);
        else cancel();
      } else if (e.key === "Enter") void confirm();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [cancel, confirm, undoFn, redoFn, picked, deletePicked]);

  // ---------- 指针交互 ----------
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (target.closest(".ss-bar-wrap") || target.closest(".ss-text-edit")) return;
    if (editRef.current) {
      // 输入法组合中点击外部：不提交不卸载（组合结束 / blur 时自然提交），
      // 否则强制卸载正在组合的输入框可能打断 IME 甚至卡死
      if (composingRef.current) {
        e.preventDefault();
        return;
      }
      // 点击输入框以外：先结束文字编辑
      e.preventDefault();
      commitText();
      return;
    }
    // 选中标注的缩放手柄
    const shandle = target.dataset.shandle as Handle | undefined;
    if (shandle && picked !== null && shapes[picked] && shapes[picked].kind !== "text") {
      const idx = picked;
      modeRef.current = {
        kind: "shape-resize",
        handle: shandle,
        idx,
        start: shapes,
        startBox: shapeBox(shapes[idx]),
        moved: false,
      };
      e.currentTarget.setPointerCapture(e.pointerId);
      return;
    }
    const handle = target.dataset.handle as Handle | undefined;
    const x = e.clientX;
    const y = e.clientY;
    const inSel =
      !!sel && hasSelRect(sel) && x >= sel.x && x <= sel.x + sel.w && y >= sel.y && y <= sel.y + sel.h;
    if (sel && inSel && !handle) {
      const lx = x - sel.x;
      const ly = y - sel.y;
      // 命中已画标注：选中并可拖动
      const hit = hitTest(shapes, lx, ly);
      if (hit >= 0) {
        setPicked(hit);
        modeRef.current = { kind: "shape", idx: hit, sx: x, sy: y, start: shapes, moved: false };
        e.currentTarget.setPointerCapture(e.pointerId);
        return;
      }
    }
    setPicked(null);
    if (tool === "text" && sel && inSel) {
      // 阻止默认行为，避免 mousedown 抢走新输入框的焦点
      e.preventDefault();
      setEditing({
        x: clamp(x - sel.x, 0, sel.w),
        y: clamp(y - sel.y - lineHeightOf(textSize) / 2, 0, sel.h),
        text: "",
        color: brushColor,
        width: textSize,
        idx: null,
      });
      return;
    }
    if (tool && sel && inSel) {
      // 标注绘制模式（选区局部坐标）
      const lx = clamp(x - sel.x, 0, sel.w);
      const ly = clamp(y - sel.y, 0, sel.h);
      const p: [number, number] = [lx, ly];
      if (tool === "rect") setDraft({ kind: "rect", ax: lx, ay: ly, x: lx, y: ly });
      else if (tool === "ellipse") setDraft({ kind: "ellipse", ax: lx, ay: ly, x: lx, y: ly });
      else if (tool === "arrow") setDraft({ kind: "arrow", x1: lx, y1: ly, x2: lx, y2: ly });
      else if (tool === "brush") setDraft({ kind: "brush", pts: [p] });
      else setDraft({ kind: "mosaic", pts: [p] });
      modeRef.current = { kind: "draw" };
    } else if (!tool && handle && sel) {
      modeRef.current = { kind: "resize", handle, start: sel };
    } else if (!tool && inSel && sel) {
      modeRef.current = { kind: "move", dx: x - sel.x, dy: y - sel.y };
    } else {
      // 重新框选：标注一并清空
      modeRef.current = { kind: "new", ax: x, ay: y };
      setSel({ x, y, w: 0, h: 0 });
      clearAnnot();
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const m = modeRef.current;
    if (!m) {
      // 悬停在标注上：显示移动光标
      const over =
        !!sel &&
        hasSelRect(sel) &&
        !editRef.current &&
        hitTest(shapes, e.clientX - sel.x, e.clientY - sel.y) >= 0;
      if (over !== overShape) setOverShape(over);
      return;
    }
    const W = window.innerWidth;
    const H = window.innerHeight;
    const x = clamp(e.clientX, 0, W);
    const y = clamp(e.clientY, 0, H);
    if (m.kind === "shape") {
      const dx = x - m.sx;
      const dy = y - m.sy;
      if (!m.moved && Math.abs(dx) + Math.abs(dy) < 2) return;
      m.moved = true;
      setHist((h) => ({
        ...h,
        cur: m.start.map((s, i) => (i === m.idx ? moveShape(s, dx, dy) : s)),
      }));
      return;
    }
    if (m.kind === "shape-resize") {
      const lx = sel ? clamp(x - sel.x, 0, sel.w) : x;
      const ly = sel ? clamp(y - sel.y, 0, sel.h) : y;
      const s0 = m.start[m.idx];
      if (!s0 || s0.kind === "text") return;
      m.moved = true;
      const next = resizeShapeTo(s0, m.startBox, resizeRect(m.startBox, m.handle, lx, ly));
      setHist((h) => ({
        ...h,
        cur: m.start.map((s, i) => (i === m.idx ? next : s)),
      }));
      return;
    }
    if (m.kind === "draw") {
      const lx = sel ? clamp(x - sel.x, 0, sel.w) : x;
      const ly = sel ? clamp(y - sel.y, 0, sel.h) : y;
      setDraft((d) => {
        if (!d) return d;
        if (d.kind === "rect" || d.kind === "ellipse") return { ...d, x: lx, y: ly };
        if (d.kind === "arrow") return { ...d, x2: lx, y2: ly };
        return { ...d, pts: [...d.pts, [lx, ly] as [number, number]] };
      });
      return;
    }
    setSel((cur) => {
      if (!cur) return cur;
      switch (m.kind) {
        case "new":
          return {
            x: Math.min(m.ax, x),
            y: Math.min(m.ay, y),
            w: Math.abs(x - m.ax),
            h: Math.abs(y - m.ay),
          };
        case "move":
          return {
            ...cur,
            x: clamp(x - m.dx, 0, W - cur.w),
            y: clamp(y - m.dy, 0, H - cur.h),
          };
        case "resize": {
          const s = m.start;
          let l = s.x;
          let r = s.x + s.w;
          let tp = s.y;
          let b = s.y + s.h;
          if (m.handle.includes("w")) l = x;
          if (m.handle.includes("e")) r = x;
          if (m.handle.includes("n")) tp = y;
          if (m.handle.includes("s")) b = y;
          return {
            x: Math.min(l, r),
            y: Math.min(tp, b),
            w: Math.abs(r - l),
            h: Math.abs(b - tp),
          };
        }
      }
      return cur;
    });
  };

  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const m = modeRef.current;
    modeRef.current = null;
    setDragging(false);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    if (m?.kind === "shape" || m?.kind === "shape-resize") {
      // 拖动结束：以拖动前快照记一条历史
      if (m.moved) setHist((h) => ({ past: [...h.past, m.start], cur: h.cur, future: [] }));
    } else if (m?.kind === "draw") {
      if (draft && draftValid(draft)) {
        const shape = draftToShape(draft, brushColor, brushSize);
        commit((s) => [...s, shape]);
      }
      setDraft(null);
    } else if (m?.kind === "new") {
      // 原地单击（没拖出有效选区）：清除选区
      setSel((cur) => (cur && cur.w >= MIN_PX && cur.h >= MIN_PX ? cur : null));
    }
  };

  // 挂在根节点：拖动时指针捕获在根上，dblclick 的目标是根而非选区
  const onDoubleClick = (e: React.MouseEvent) => {
    const el = e.target as HTMLElement;
    if (!sel || !hasSelRect(sel) || el.closest(".ss-bar-wrap") || el.closest(".ss-text-edit")) return;
    const x = e.clientX;
    const y = e.clientY;
    if (x < sel.x || x > sel.x + sel.w || y < sel.y || y > sel.y + sel.h) return;
    const hit = hitTest(shapes, e.clientX - sel.x, e.clientY - sel.y);
    if (hit >= 0 && shapes[hit].kind === "text") return startEditText(hit);
    if (hit >= 0 || tool === "text" || editRef.current) return;
    void confirm();
  };

  const onContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    if (editRef.current) return cancelText();
    if (sel) {
      setSel(null);
      clearAnnot();
    } else {
      cancel();
    }
  };

  // ---------- 属性面板（选中标注 > 编辑中文字 > 当前工具） ----------
  // text 的 width 字段直接存字号，其余标注存线宽档位
  const pickedShape = picked !== null ? shapes[picked] : undefined;
  const target: { kind: Shape["kind"]; color?: string; width: number } | null = pickedShape
    ? { kind: pickedShape.kind, color: pickedShape.kind === "mosaic" ? undefined : pickedShape.color, width: pickedShape.width }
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

  const hasSel = !!sel && sel.w >= MIN_PX && sel.h >= MIN_PX;
  const kx = natural ? natural.w / window.innerWidth : window.devicePixelRatio;
  const ky = natural ? natural.h / window.innerHeight : window.devicePixelRatio;

  // 工具栏（主栏 + 下方属性面板）：右缘对齐选区右缘，越界时钳回屏内；
  // 选区下方放不下时整体上移，保证属性面板完整可见
  const [barEl, setBarEl] = useState<HTMLDivElement | null>(null);
  const [barSize, setBarSize] = useState({ w: 400, h: 44 });
  useEffect(() => {
    if (!barEl) return;
    const measure = () => setBarSize({ w: barEl.offsetWidth, h: barEl.offsetHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(barEl);
    return () => ro.disconnect();
  }, [barEl]);
  const barLeft = sel
    ? clamp(sel.x + sel.w - barSize.w, BAR_GAP, Math.max(BAR_GAP, window.innerWidth - barSize.w - BAR_GAP))
    : 0;
  const barTop = sel
    ? Math.max(BAR_GAP, Math.min(sel.y + sel.h + BAR_GAP, window.innerHeight - barSize.h - BAR_GAP))
    : 0;

  const pickBox = pickedShape && sel && !editing ? shapeBox(pickedShape) : null;
  const editMetrics = editing ? measureText(editing.text || " ", editing.width) : null;

  return (
    <div
      className={`ss-root${dragging ? " dragging" : ""}${tool ? " tooling" : ""}${
        tool === "text" ? " texting" : ""
      }${overShape ? " over-shape" : ""}`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onContextMenu={onContextMenu}
      onDoubleClick={onDoubleClick}
    >
      {src && <img className="ss-frame" src={src} onLoad={onLoad} draggable={false} alt="" />}
      {!hasSel && <div className="ss-mask" />}
      {!sel && <div className="ss-hint">{t("screenshot.hint")}</div>}
      {sel && (
        <div
          className="ss-sel"
          style={{ left: sel.x, top: sel.y, width: sel.w, height: sel.h }}
        >
          <span className="ss-size">
            {Math.round(sel.w * kx)} × {Math.round(sel.h * ky)}
          </span>
          {hasSel && !dragging && !tool &&
            HANDLES.map((h) => <span key={h} className={`ss-handle ${h}`} data-handle={h} />)}
        </div>
      )}
      {hasSel && sel && (
        <canvas
          ref={canvasRef}
          className="ss-annot"
          style={{ left: sel.x, top: sel.y, width: sel.w, height: sel.h }}
        />
      )}
      {pickBox && sel && (
        <div
          className="ss-pick"
          style={{
            left: sel.x + pickBox.x - 4,
            top: sel.y + pickBox.y - 4,
            width: pickBox.w + 8,
            height: pickBox.h + 8,
          }}
        />
      )}
      {/* 选中标注的缩放手柄（文字用属性面板改字号，不给手柄） */}
      {pickBox && sel && pickedShape && pickedShape.kind !== "text" && !dragging &&
        HANDLES.map((h) => (
          <span
            key={h}
            className="ss-shandle"
            data-shandle={h}
            style={{
              left: sel.x + pickBox.x + pickBox.w * (h.includes("e") ? 1 : h.includes("w") ? 0 : 0.5),
              top: sel.y + pickBox.y + pickBox.h * (h.includes("s") ? 1 : h.includes("n") ? 0 : 0.5),
            }}
          />
        ))}
      {editing && editMetrics && sel && (
        <textarea
          ref={textRef}
          className="ss-text-edit"
          value={editing.text}
          spellCheck={false}
          wrap="off"
          style={{
            left: sel.x + editing.x - 3,
            top: sel.y + editing.y - 3,
            width: Math.max(editMetrics.w, editMetrics.fs) + 4,
            height: editMetrics.h,
            font: fontOf(editMetrics.fs),
            lineHeight: `${editMetrics.lh}px`,
            color: editing.color,
          }}
          onChange={(e) => setEditing({ ...editing, text: e.target.value })}
          onCompositionStart={() => {
            composingRef.current = true;
          }}
          onCompositionEnd={(e) => {
            composingRef.current = false;
            if (editRef.current) {
              setEditing({ ...editRef.current, text: (e.target as HTMLTextAreaElement).value });
            }
          }}
          onBlur={commitText}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Escape") {
              e.preventDefault();
              cancelText();
            } else if (
              e.key === "Enter" &&
              !e.shiftKey &&
              !e.nativeEvent.isComposing &&
              // Safari/WKWebView：输入法回车上屏时 compositionend 先于该 keydown 触发，
              // isComposing 已是 false，只能靠 keyCode 229 识别（否则上屏即提交文字）
              e.nativeEvent.keyCode !== 229
            ) {
              e.preventDefault();
              commitText();
            }
          }}
        />
      )}
      {hasSel && !dragging && sel && (
        <div
          ref={setBarEl}
          className="ss-bar-wrap"
          style={{ left: barLeft, top: barTop }}
          // 阻止按钮抢焦点：编辑文字时可直接改颜色 / 字号
          onMouseDown={(e) => e.preventDefault()}
        >
          <div className="ss-bar">
            <button
              className="ss-tool"
              title={t("screenshot.undo")}
              disabled={!hist.past.length && !editing}
              onClick={undoFn}
            >
              <Icon paths={ICONS.undo} />
            </button>
            <button
              className="ss-tool"
              title={t("screenshot.redo")}
              disabled={!hist.future.length}
              onClick={redoFn}
            >
              <Icon paths={ICONS.redo} />
            </button>
            <span className="ss-sep" />
            {TOOLS.map((tl) => (
              <button
                key={tl}
                className={`ss-tool${tool === tl ? " active" : ""}`}
                title={t(`screenshot.${tl}`)}
                onClick={() => chooseTool(tl)}
              >
                <Icon paths={ICONS[tl]} />
              </button>
            ))}
            <span className="ss-sep" />
            <button className="tp-btn" onClick={cancel}>
              {t("screenshot.cancel")}
            </button>
            <button className="tp-btn primary" onClick={() => void confirm()}>
              {t("screenshot.confirm")}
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
                  {(FONT_CHOICES.includes(target.width)
                    ? FONT_CHOICES
                    : [target.width, ...FONT_CHOICES]
                  ).map((fs) => (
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
                  <button className="ss-tool" title={t("screenshot.delete")} onClick={deletePicked}>
                    <Icon paths={ICONS_DELETE} />
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

const ICONS_DELETE = ["M3 4.5H13", "M6.5 4.5V3H9.5V4.5", "M4.5 4.5 5.2 13H10.8L11.5 4.5"];

function hasSelRect(sel: Rect) {
  return sel.w >= MIN_PX && sel.h >= MIN_PX;
}
