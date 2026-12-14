import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { emit, listen } from "@tauri-apps/api/event";
import { save } from "@tauri-apps/plugin-dialog";
import { api } from "../api";
import {
  AnnotLayer,
  AnnotToolbar,
  DragMode,
  Icon,
  annotHandleDown,
  annotPointerDown,
  annotPointerMove,
  annotPointerUp,
  applyEdit,
  buildPixelated,
  clamp,
  draftToShape,
  hitTest,
  newCanvas,
  paintShapesTo,
  reuseCanvas,
  useAnnotations,
} from "./annotate";
import { canvasToDataUrl } from "../inlineImages";

/** macOS：触控板捏合以 ctrlKey 滚轮事件上报，单次 delta 很小，需要更大的缩放系数 */
const IS_MAC = /Mac/i.test(navigator.userAgent);

/**
 * 正文内联图片的独立查看 / 标注窗口（label = image-viewer，编辑框里双击图片或右键「查看」打开）。
 * - 图片默认按窗口宽度适配（最宽 = 窗口宽度，小图保持原尺寸不放大，随窗口缩放而缩放）；
 *   高度超出窗口时可上下滚动。
 * - 底部居中悬浮与区域截图相同的标注工具栏，最左侧是放大 / 缩小。
 * - 滚轮缩放（以光标为中心）；适配后高度超出窗口时滚轮为上下滚动，Ctrl + 滚轮才缩放；按住空格 + 左键拖动平移。
 * - 标注交互与截图一致：单击选中、拖动、手柄缩放，Delete 删除，双击文字重新编辑。
 * - 双击图片 / Enter / 「完成」把标注合成进图片并回填到正文（没有标注时直接关闭），
 *   Esc / 「取消」放弃（有选中标注时 Esc 先取消选中）。
 */

/** 图片与窗口边缘的留白 */
const PAD = 12;
/** 缩放范围（相对原图像素）与每次按钮缩放的倍率 */
const MIN_ZOOM = 0.05;
const MAX_ZOOM = 8;
const STEP = 1.25;

const ICON_ZOOM_IN = ["M7 2.5a4.5 4.5 0 1 0 0 9a4.5 4.5 0 1 0 0-9", "M10.3 10.3 13.5 13.5", "M5 7h4", "M7 5v4"];
const ICON_ZOOM_OUT = ["M7 2.5a4.5 4.5 0 1 0 0 9a4.5 4.5 0 1 0 0-9", "M10.3 10.3 13.5 13.5", "M5 7h4"];

type ViewerImage = { src: string; token: string };
/** nw/nh 原图像素；lw/lh 标注坐标系（载入时一次确定，之后缩放只改显示比例） */
type Geo = { nw: number; nh: number; lw: number; lh: number };
/** 显示：标注坐标 × s = 屏幕像素，(x, y) 为图片左上角在窗口中的位置 */
type View = { s: number; x: number; y: number };
type Win = { w: number; h: number };

/** 适配窗口的显示比例：按宽度适配，显示宽度 = min(可用宽度, 原图宽度)（小图不放大） */
function fitScale(g: Geo, w: Win) {
  const aw = Math.max(1, w.w - PAD * 2);
  return Math.min(aw, g.nw) / g.lw;
}

/** 按宽度适配后高度是否超出窗口（超出时滚轮滚动，否则滚轮缩放） */
function tallAtFit(g: Geo, w: Win) {
  return g.lh * fitScale(g, w) > w.h - PAD * 2;
}

/** 约束位置：某方向放得下则居中，放不下则不留出超过 PAD 的空白 */
function clampView(v: View, g: Geo, w: Win): View {
  const cw = g.lw * v.s;
  const ch = g.lh * v.s;
  const x = cw <= w.w - PAD * 2 ? (w.w - cw) / 2 : clamp(v.x, w.w - PAD - cw, PAD);
  const y = ch <= w.h - PAD * 2 ? (w.h - ch) / 2 : clamp(v.y, w.h - PAD - ch, PAD);
  return { s: v.s, x, y };
}

export default function ImageViewer() {
  const [img, setImg] = useState<(ViewerImage & { id: number }) | null>(null);
  const shownRef = useRef(false);

  useEffect(() => {
    let id = 0;
    const set = (v: ViewerImage | null) => v && setImg({ ...v, id: ++id });
    api.viewerImage().then(set).catch(console.error);
    // 窗口已打开时再次「查看」：后端推送新图片（重新挂载会话，标注清零）
    const un = listen<ViewerImage>("viewer-image", (e) => set(e.payload));
    return () => {
      void un.then((f) => f());
    };
  }, []);

  // 图片载入后再显示窗口，避免先闪一下空白
  const onShown = useCallback(() => {
    if (shownRef.current) return;
    shownRef.current = true;
    const w = getCurrentWindow();
    w.show()
      .then(() => w.setFocus())
      .catch(console.error);
  }, []);

  return img ? <ViewerSession key={img.id} src={img.src} token={img.token} onLoaded={onShown} /> : null;
}

function ViewerSession({ src, token, onLoaded }: { src: string; token: string; onLoaded: () => void }) {
  const { t } = useTranslation();
  const a = useAnnotations();
  const { tool, shapes, draft, brushColor, brushSize, picked, editing, editRef } = a;
  const { setPicked, commitText, cancelText, undoFn, redoFn, deletePicked } = a;

  const [geo, setGeo] = useState<Geo | null>(null);
  const [win, setWin] = useState<Win>({ w: window.innerWidth, h: window.innerHeight });
  const [view, setView] = useState<View | null>(null);
  // 适配模式：窗口缩放时跟着重新适配；用户手动缩放后退出
  const fitRef = useRef(true);
  const [dragging, setDragging] = useState(false);
  const [space, setSpace] = useState(false);
  const [panning, setPanning] = useState(false);
  const modeRef = useRef<DragMode | null>(null);
  const panRef = useRef<{ cx: number; cy: number; x: number; y: number } | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const pixRef = useRef<HTMLCanvasElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const maskRef = useRef<HTMLCanvasElement | null>(null);
  const tmpRef = useRef<HTMLCanvasElement | null>(null);
  // 事件回调里读最新值
  const geoRef = useRef(geo);
  geoRef.current = geo;
  const winRef = useRef(win);
  winRef.current = win;

  useEffect(() => {
    const onResize = () => setWin({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // 窗口尺寸变化：适配模式下重新适配，否则只重新约束位置
  useEffect(() => {
    if (!geo) return;
    setView((v) => {
      if (!v) return v;
      return clampView(fitRef.current ? { ...v, s: fitScale(geo, win) } : v, geo, win);
    });
  }, [geo, win]);

  const onLoad = (e: React.SyntheticEvent<HTMLImageElement>) => {
    const el = e.currentTarget;
    const nw = el.naturalWidth || 1;
    const nh = el.naturalHeight || 1;
    const aw = Math.max(1, window.innerWidth - PAD * 2);
    const s0 = Math.min(1, aw / nw);
    const g: Geo = { nw, nh, lw: nw * s0, lh: nh * s0 };
    const w = { w: window.innerWidth, h: window.innerHeight };
    setGeo(g);
    setView(clampView({ s: fitScale(g, w), x: 0, y: PAD }, g, w)); // 超高的图从顶部开始
    onLoaded();
    setTimeout(() => {
      pixRef.current = buildPixelated(el, nw, nh);
    }, 0);
  };

  // 标注坐标 → 原图像素
  const k = geo ? geo.nw / geo.lw : 1;
  const scale = view?.s ?? 1;

  /** 以窗口内 (cx, cy) 为中心缩放 factor 倍 */
  const zoomAt = useCallback((cx: number, cy: number, factor: number) => {
    const g = geoRef.current;
    if (!g) return;
    const kk = g.nw / g.lw;
    fitRef.current = false;
    setView((v) => {
      if (!v) return v;
      const s = clamp(v.s * factor, MIN_ZOOM * kk, MAX_ZOOM * kk);
      if (s === v.s) return v;
      const x = cx - ((cx - v.x) * s) / v.s;
      const y = cy - ((cy - v.y) * s) / v.s;
      return clampView({ s, x, y }, g, winRef.current);
    });
  }, []);
  const zoomCenter = (factor: number) => zoomAt(win.w / 2, win.h / 2, factor);

  // 滚轮：适配后超高的图滚动，否则缩放；Ctrl + 滚轮始终缩放（非 passive 才能拦下 WebView 自带缩放）
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const onWheel = (e: WheelEvent) => {
      const g = geoRef.current;
      if (!g) return;
      if ((e.target as HTMLElement).closest?.(".ss-bar-wrap")) return;
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? winRef.current.h : 1;
      const dx = e.deltaX * unit;
      const dy = e.deltaY * unit;
      if (e.ctrlKey || e.metaKey || !tallAtFit(g, winRef.current)) {
        // Mac 触控板捏合（ctrlKey）：delta 只有个位数，0.0015 几乎缩不动；其余情况保持原系数
        const rate = IS_MAC && e.ctrlKey ? 0.01 : 0.0015;
        zoomAt(e.clientX, e.clientY, Math.exp(-dy * rate));
        return;
      }
      // Shift + 滚轮横向滚动
      const [mx, my] = e.shiftKey && !dx ? [dy, 0] : [dx, dy];
      setView((v) => (v ? clampView({ ...v, x: v.x - mx, y: v.y - my }, g, winRef.current) : v));
    };
    root.addEventListener("wheel", onWheel, { passive: false });
    return () => root.removeEventListener("wheel", onWheel);
  }, [zoomAt]);

  // 按住空格：进入平移状态（文字输入时空格照常输入）
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.code !== "Space" || editRef.current) return;
      e.preventDefault();
      if (!e.repeat) setSpace(true);
    };
    const up = (e: KeyboardEvent) => {
      if (e.code === "Space") setSpace(false);
    };
    const blur = () => setSpace(false);
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
    };
  }, [editRef]);

  // ---------- 标注层重绘 ----------
  useEffect(() => {
    const cv = canvasRef.current;
    if (!cv || !geo) return;
    cv.width = geo.nw;
    cv.height = geo.nh;
    const ctx = cv.getContext("2d")!;
    ctx.setTransform(k, 0, 0, k, 0, 0);
    // 正在重新编辑的文字由输入框显示，画布上先隐藏
    let all = editing?.idx != null ? shapes.filter((_, i) => i !== editing.idx) : shapes;
    if (draft) all = [...all, draftToShape(draft, brushColor, brushSize)];
    paintShapesTo(
      ctx,
      all,
      k,
      k,
      0,
      0,
      geo.lw,
      geo.lh,
      pixRef.current,
      (w, h) => reuseCanvas(maskRef, w, h),
      (w, h) => reuseCanvas(tmpRef, w, h),
    );
  }, [geo, k, shapes, draft, brushColor, brushSize, editing]);

  const close = useCallback(() => void getCurrentWindow().close().catch(console.error), []);

  /** 标注合成进原图（原始分辨率）；没有图片时返回 null */
  const compose = useCallback(() => {
    const el = imgRef.current;
    if (!el || !geo) return null;
    const finalShapes = editRef.current ? applyEdit(shapes, editRef.current) : shapes;
    const cv = newCanvas(geo.nw, geo.nh);
    const ctx = cv.getContext("2d")!;
    ctx.drawImage(el, 0, 0, geo.nw, geo.nh);
    ctx.setTransform(k, 0, 0, k, 0, 0);
    paintShapesTo(
      ctx,
      finalShapes,
      k,
      k,
      0,
      0,
      geo.lw,
      geo.lh,
      pixRef.current ?? buildPixelated(el, geo.nw, geo.nh),
      newCanvas,
      newCanvas,
    );
    return cv;
  }, [shapes, geo, k, editRef]);

  // 完成：合成结果以 data URL 回传主窗口（替换正文里的那张图 / 绳上图片卡片）；没有标注时直接关闭
  const confirm = useCallback(async () => {
    const hasShapes = shapes.length > 0 || !!editRef.current;
    const cv = hasShapes ? compose() : null;
    if (!cv) return close();
    // 与粘贴图片一致优先 webp；不支持时（macOS）含透明回落 png，否则 jpeg。
    // 绳上图片卡片的编辑（token 以 card: 开头）落成独立文件，统一 PNG 保证兼容（拖进各类应用都能识别）
    const url = token.startsWith("card:") ? cv.toDataURL("image/png") : canvasToDataUrl(cv, 0.9);
    try {
      await emit("image-edited", { token, src: url });
    } catch (err) {
      console.error(err);
    }
    close();
  }, [shapes, compose, token, close, editRef]);

  // 下载：与截图工具栏一致，合成为 PNG 存到用户选择的位置，随后关闭窗口
  const download = useCallback(async () => {
    const cv = compose();
    if (!cv) return;
    const d = new Date();
    const p2 = (n: number) => String(n).padStart(2, "0");
    const name = `图片_${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}_${p2(d.getHours())}${p2(
      d.getMinutes(),
    )}${p2(d.getSeconds())}.png`;
    const path = await save({
      defaultPath: name,
      filters: [{ name: t("screenshot.saveFilter"), extensions: ["png"] }],
    });
    if (!path) return;
    try {
      await api.writeDataUrl(path, cv.toDataURL("image/png"));
      close();
    } catch (err) {
      console.error(err);
    }
  }, [compose, close, t]);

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
        else close();
      } else if (e.key === "Enter") void confirm();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [close, confirm, undoFn, redoFn, picked, deletePicked, setPicked, editRef]);

  // ---------- 指针交互（坐标换算到标注坐标系） ----------
  const toLocal = (clientX: number, clientY: number) => {
    const r = stageRef.current?.getBoundingClientRect();
    if (!r) return { lx: 0, ly: 0 };
    return { lx: (clientX - r.left) / scale, ly: (clientY - r.top) / scale };
  };
  const inStage = (lx: number, ly: number) => !!geo && lx >= 0 && ly >= 0 && lx <= geo.lw && ly <= geo.lh;

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !geo || !view) return;
    const target = e.target as HTMLElement;
    if (target.closest(".ss-bar-wrap") || target.closest(".ss-text-edit")) return;
    if (editRef.current) {
      // 输入法组合中点击外部：不提交不卸载（避免打断 IME）
      e.preventDefault();
      if (!a.composingRef.current) commitText();
      return;
    }
    // 空格 + 左键：平移
    if (space) {
      e.preventDefault();
      panRef.current = { cx: e.clientX, cy: e.clientY, x: view.x, y: view.y };
      setPanning(true);
      e.currentTarget.setPointerCapture(e.pointerId);
      return;
    }
    let m: DragMode | null = annotHandleDown(a, target);
    if (!m) {
      const { lx, ly } = toLocal(e.clientX, e.clientY);
      if (inStage(lx, ly)) {
        m = annotPointerDown(a, lx, ly, geo.lw, geo.lh, e.clientX, e.clientY, () => e.preventDefault());
      } else {
        setPicked(null);
      }
    }
    if (!m) return;
    modeRef.current = m;
    e.currentTarget.setPointerCapture(e.pointerId);
    if (m.kind === "draw") setDragging(true);
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const p = panRef.current;
    if (p) {
      const g = geo;
      if (!g) return;
      const nx = p.x + e.clientX - p.cx;
      const ny = p.y + e.clientY - p.cy;
      setView((v) => (v ? clampView({ ...v, x: nx, y: ny }, g, win) : v));
      return;
    }
    const m = modeRef.current;
    const { lx, ly } = toLocal(e.clientX, e.clientY);
    if (!m) {
      // 悬停在标注上：显示移动光标
      const over = !editRef.current && !space && inStage(lx, ly) && hitTest(shapes, lx, ly) >= 0;
      if (over !== a.overShape) a.setOverShape(over);
      return;
    }
    if (!geo) return;
    const dx = m.kind === "shape" ? (e.clientX - m.sx) / scale : 0;
    const dy = m.kind === "shape" ? (e.clientY - m.sy) / scale : 0;
    annotPointerMove(a, m, dx, dy, clamp(lx, 0, geo.lw), clamp(ly, 0, geo.lh));
  };

  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    if (panRef.current) {
      panRef.current = null;
      setPanning(false);
      return;
    }
    const m = modeRef.current;
    modeRef.current = null;
    setDragging(false);
    annotPointerUp(a, m);
  };

  const onDoubleClick = (e: React.MouseEvent) => {
    const el = e.target as HTMLElement;
    if (space || el.closest(".ss-bar-wrap") || el.closest(".ss-text-edit")) return;
    const { lx, ly } = toLocal(e.clientX, e.clientY);
    if (!inStage(lx, ly)) return;
    const hit = hitTest(shapes, lx, ly);
    if (hit >= 0 && shapes[hit].kind === "text") return a.startEditText(hit);
    if (hit >= 0 || tool === "text" || editRef.current) return;
    void confirm();
  };

  // 右键：结束文字编辑 / 取消选中标注（不关闭窗口，免得误丢标注）
  const onContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    if (editRef.current) return cancelText();
    if (picked !== null) setPicked(null);
  };

  const zoomPct = geo ? Math.round((scale / k) * 100) : 100;

  return (
    <div
      ref={rootRef}
      className={`iv-root${dragging ? " dragging" : ""}${tool ? " tooling" : ""}${
        tool === "text" ? " texting" : ""
      }${a.overShape ? " over-shape" : ""}${space ? " panning-ready" : ""}${panning ? " panning" : ""}`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onContextMenu={onContextMenu}
      onDoubleClick={onDoubleClick}
    >
      <div
        ref={stageRef}
        className="iv-stage"
        style={
          geo && view
            ? { left: view.x, top: view.y, width: geo.lw, height: geo.lh, transform: `scale(${view.s})` }
            : { visibility: "hidden" }
        }
      >
        <img ref={imgRef} className="iv-img" src={src} alt="" draggable={false} onLoad={onLoad} />
        {geo && <canvas ref={canvasRef} className="iv-annot" />}
        {geo && <AnnotLayer a={a} ox={0} oy={0} dragging={dragging} />}
      </div>
      {geo && !dragging && !panning && (
        <div
          className="ss-bar-wrap iv-bar"
          // 阻止按钮抢焦点：编辑文字时可直接改颜色 / 字号
          onMouseDown={(e) => e.preventDefault()}
        >
          <AnnotToolbar
            a={a}
            onCancel={close}
            onDownload={() => void download()}
            onConfirm={() => void confirm()}
            confirmLabel={t("ed.viewerDone")}
            leading={
              <>
                <button
                  className="ss-tool"
                  title={`${t("ed.zoomIn")} · ${zoomPct}%`}
                  disabled={scale >= MAX_ZOOM * k}
                  onClick={() => zoomCenter(STEP)}
                >
                  <Icon paths={ICON_ZOOM_IN} />
                </button>
                <button
                  className="ss-tool"
                  title={`${t("ed.zoomOut")} · ${zoomPct}%`}
                  disabled={scale <= MIN_ZOOM * k}
                  onClick={() => zoomCenter(1 / STEP)}
                >
                  <Icon paths={ICON_ZOOM_OUT} />
                </button>
              </>
            }
          />
        </div>
      )}
    </div>
  );
}
