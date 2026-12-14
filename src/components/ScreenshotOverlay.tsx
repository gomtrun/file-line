import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { save } from "@tauri-apps/plugin-dialog";
import { api } from "../api";
import {
  AnnotLayer,
  AnnotToolbar,
  BAR_GAP,
  DragMode,
  HANDLES,
  Handle,
  MIN_PX,
  Rect,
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
  nextFrame,
  paintShapesTo,
  reuseCanvas,
  useAnnotations,
} from "./annotate";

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
/** 页面视口是否已与所在屏幕一致（截图窗口无边框铺满整屏） */
const viewportFits = () =>
  Math.abs(window.innerWidth - window.screen.width) <= 2 &&
  Math.abs(window.innerHeight - window.screen.height) <= 2;

function ScreenshotSession({ frame }: { frame: ArrayBuffer }) {
  const { t } = useTranslation();
  // 视口尺寸变化（显示后 WKWebView 才更新视口）时重新渲染：
  // 渲染期按 innerWidth / innerHeight 算的缩放比、工具栏位置随之刷新
  const [, setVp] = useState(0);
  useEffect(() => {
    const onResize = () => setVp((n) => n + 1);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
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
  const a = useAnnotations();
  const { tool, shapes, draft, brushColor, brushSize, picked, editing, editRef } = a;
  const { setPicked, commitText, cancelText, undoFn, redoFn, clearAnnot, deletePicked } = a;

  // 整帧像素化版（马赛克取样），帧加载完成时构建
  const pixRef = useRef<HTMLCanvasElement | null>(null);
  // 标注层与马赛克管线的复用画布
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const maskRef = useRef<HTMLCanvasElement | null>(null);
  const tmpRef = useRef<HTMLCanvasElement | null>(null);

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
      setTimeout(() => {
        pixRef.current = buildPixelated(img, nw, nh);
      }, 0);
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
      // 隐藏期间窗口被改过尺寸（换屏 / 首次）时，WKWebView 要显示后才更新视口：
      // 等视口跟上屏幕尺寸再恢复不透明，否则框选范围被钳在旧尺寸里
      for (let i = 0; i < 30 && !viewportFits(); i++) await nextFrame();
      (window as any).__shotLog?.(
        `viewport ${window.innerWidth}x${window.innerHeight} screen ${window.screen.width}x${window.screen.height}`,
      );
    }
    await api.screenshotReveal();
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
      (w, h) => reuseCanvas(maskRef, w, h),
      (w, h) => reuseCanvas(tmpRef, w, h),
    );
  }, [sel, shapes, draft, natural, brushColor, brushSize, editing]);

  const cancel = useCallback(() => void api.screenshotCancel(), []);

  // 导出：选区的原始像素坐标 + 标注层（透明 PNG → base64，无标注为空），交给后端裁剪叠加
  const exportShot = useCallback(async () => {
    if (!sel || !natural || sel.w < MIN_PX || sel.h < MIN_PX) return null;
    // 未提交的文字一并带上
    const finalShapes = editRef.current ? applyEdit(shapes, editRef.current) : shapes;
    // 逻辑坐标 → 冻结帧原始像素（图片铺满窗口，按比例换算，兼容任意缩放）
    const kx = natural.w / window.innerWidth;
    const ky = natural.h / window.innerHeight;
    let annot: string | undefined;
    if (finalShapes.length && pixRef.current) {
      const cv = newCanvas(Math.max(1, Math.round(sel.w * kx)), Math.max(1, Math.round(sel.h * ky)));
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
        newCanvas,
        newCanvas,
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
    return {
      x: Math.round(sel.x * kx),
      y: Math.round(sel.y * ky),
      w: Math.max(1, Math.round(sel.w * kx)),
      h: Math.max(1, Math.round(sel.h * ky)),
      annot,
    };
  }, [sel, natural, shapes, editRef]);

  // 确认：挂到绳上
  const confirm = useCallback(async () => {
    const r = await exportShot();
    if (r) void api.screenshotConfirm(r.x, r.y, r.w, r.h, r.annot);
  }, [exportShot]);

  // 下载：选择保存路径后写出 PNG（取消保存对话框则继续编辑）
  const download = useCallback(async () => {
    const r = await exportShot();
    if (!r) return;
    const d = new Date();
    const p2 = (n: number) => String(n).padStart(2, "0");
    const name = `截图_${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}_${p2(d.getHours())}${p2(
      d.getMinutes(),
    )}${p2(d.getSeconds())}.png`;
    const path = await save({
      defaultPath: name,
      filters: [{ name: t("screenshot.saveFilter"), extensions: ["png"] }],
    });
    if (!path) return;
    await api.screenshotSave(r.x, r.y, r.w, r.h, path, r.annot).catch(console.error);
  }, [exportShot, t]);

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
  }, [cancel, confirm, undoFn, redoFn, picked, deletePicked, setPicked, editRef]);

  // ---------- 指针交互 ----------
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (target.closest(".ss-bar-wrap") || target.closest(".ss-text-edit")) return;
    if (editRef.current) {
      // 输入法组合中点击外部：不提交不卸载（组合结束 / blur 时自然提交），
      // 否则强制卸载正在组合的输入框可能打断 IME 甚至卡死
      if (a.composingRef.current) {
        e.preventDefault();
        return;
      }
      // 点击输入框以外：先结束文字编辑
      e.preventDefault();
      commitText();
      return;
    }
    // 选中标注的缩放手柄
    const resize = annotHandleDown(a, target);
    if (resize) {
      modeRef.current = resize;
      e.currentTarget.setPointerCapture(e.pointerId);
      return;
    }
    const handle = target.dataset.handle as Handle | undefined;
    const x = e.clientX;
    const y = e.clientY;
    const inSel =
      !!sel && hasSelRect(sel) && x >= sel.x && x <= sel.x + sel.w && y >= sel.y && y <= sel.y + sel.h;
    if (sel && inSel && !handle) {
      // 命中已画标注 → 选中拖动；文字工具 → 输入框；其它工具 → 绘制（选区局部坐标）
      const m = annotPointerDown(a, x - sel.x, y - sel.y, sel.w, sel.h, x, y, () => e.preventDefault());
      if (m) {
        modeRef.current = m;
        e.currentTarget.setPointerCapture(e.pointerId);
        if (m.kind === "draw") setDragging(true);
        return;
      }
      if (tool) return;
    } else {
      setPicked(null);
    }
    if (!tool && handle && sel) {
      modeRef.current = { kind: "resize", handle, start: sel };
    } else if (!tool && inSel && sel) {
      modeRef.current = { kind: "move", dx: x - sel.x, dy: y - sel.y };
    } else if (tool && sel && inSel) {
      return;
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
      if (over !== a.overShape) a.setOverShape(over);
      return;
    }
    const W = window.innerWidth;
    const H = window.innerHeight;
    const x = clamp(e.clientX, 0, W);
    const y = clamp(e.clientY, 0, H);
    const lx = sel ? clamp(x - sel.x, 0, sel.w) : x;
    const ly = sel ? clamp(y - sel.y, 0, sel.h) : y;
    const dx = m.kind === "shape" ? x - m.sx : 0;
    const dy = m.kind === "shape" ? y - m.sy : 0;
    if (annotPointerMove(a, m, dx, dy, lx, ly)) return;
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
    if (annotPointerUp(a, m)) return;
    if (m?.kind === "new") {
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
    if (hit >= 0 && shapes[hit].kind === "text") return a.startEditText(hit);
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

  return (
    <div
      className={`ss-root${dragging ? " dragging" : ""}${tool ? " tooling" : ""}${
        tool === "text" ? " texting" : ""
      }${a.overShape ? " over-shape" : ""}`}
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
      {sel && <AnnotLayer a={a} ox={sel.x} oy={sel.y} dragging={dragging} />}
      {hasSel && !dragging && sel && (
        <div
          ref={setBarEl}
          className="ss-bar-wrap"
          style={{ left: barLeft, top: barTop }}
          // 阻止按钮抢焦点：编辑文字时可直接改颜色 / 字号
          onMouseDown={(e) => e.preventDefault()}
        >
          <AnnotToolbar
            a={a}
            onCancel={cancel}
            onDownload={() => void download()}
            onConfirm={() => void confirm()}
            confirmLabel={t("screenshot.confirm")}
          />
        </div>
      )}
    </div>
  );
}

function hasSelRect(sel: Rect) {
  return sel.w >= MIN_PX && sel.h >= MIN_PX;
}
