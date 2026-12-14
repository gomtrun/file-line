import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface Props {
  /** DOM id（量取矩形用） */
  id: string;
  title: string;
  width: number;
  /** 弹窗矩形变化（卸载时传 null 撤销），驱动 Rust 端点击命中区上报 */
  onRect: (r: Rect | null) => void;
  onClose: () => void;
  /** 标题栏右侧的额外按钮（打勾等），渲染在关闭按钮左侧 */
  headRight?: React.ReactNode;
  /** 层级（同一时刻可开多个弹窗，数字大的在上面） */
  z?: number;
  /** 被点击 / 拖动时置顶 */
  onFocus?: () => void;
  children: React.ReactNode;
  /** 点击弹窗外部关闭（便笺编辑器关掉，避免误触丢内容） */
  closeOnOutside?: boolean;
  bodyClassName?: string;
  /** 允许拖拽四个角缩放；尺寸按 id 记在 localStorage */
  resizable?: boolean;
  /**
   * 左侧额外宽度（侧边面板）：弹窗向左长出这么宽，主内容区位置不动。
   * width / 缩放记录的尺寸都只算主内容区，不含这部分
   */
  leftExtra?: number;
  /** 缩放尺寸的记忆 key（默认同 id；同类弹窗多开时共用一份尺寸） */
  sizeId?: string;
}

type Corner = "tl" | "tr" | "bl" | "br";
const MIN_W = 360;
const MIN_H = 260;
const sizeKey = (id: string) => `wdlg-size:${id}`;

function loadSize(id: string): { w: number; h: number } | null {
  try {
    const v = JSON.parse(localStorage.getItem(sizeKey(id)) || "null");
    if (v && isFinite(v.w) && isFinite(v.h) && v.w >= MIN_W && v.h >= MIN_H) {
      return { w: v.w, h: v.h };
    }
  } catch {
    /* 损坏的记录忽略 */
  }
  return null;
}

/**
 * 窗口样式弹窗：顶部标题栏（左标题 / 右按钮）+ 内容区，可拖动。
 * 打开时 App 会把窗口临时全屏化，这里按屏幕居中并上报矩形给命中区。
 */
const BASE_Z = 1250;

/**
 * 同类弹窗多开时错开摆放：每个弹窗挂载时占一个最小的空闲槽位（按 sizeId 分组），
 * 位置按槽位向右下偏移，卸载时归还槽位。用槽位而不是碰撞检测，窗口 resize 重新居中时也稳定
 */
const CASCADE = 28;
const slots = new Map<string, Set<number>>();
function takeSlot(key: string): number {
  let used = slots.get(key);
  if (!used) slots.set(key, (used = new Set()));
  let i = 0;
  while (used.has(i)) i++;
  used.add(i);
  return i;
}
function releaseSlot(key: string, i: number) {
  slots.get(key)?.delete(i);
}

export default function WindowDialog({
  id,
  title,
  width,
  onRect,
  onClose,
  headRight,
  z,
  onFocus,
  children,
  closeOnOutside,
  bodyClassName,
  resizable,
  leftExtra = 0,
  sizeId,
}: Props) {
  const sid = sizeId ?? id;
  const { t } = useTranslation();
  // 尺寸：h = null 表示高度随内容；缩放过（或有记录）后固定宽高
  const [size, setSize] = useState<{ w: number; h: number | null }>(() => {
    const saved = resizable ? loadSize(sid) : null;
    return saved ?? { w: width, h: null };
  });
  // 正在拖拽的角（拖拽中保持该角图标可见）
  const [resizing, setResizing] = useState<Corner | null>(null);
  const resizeRef = useRef<{
    corner: Corner;
    sx: number;
    sy: number;
    x0: number;
    y0: number;
    w0: number;
    h0: number;
  } | null>(null);
  // pos.x 是主内容区左缘（不含左侧额外宽度），侧边面板展开 / 收起时主区原地不动
  const [pos, setPos] = useState(() => ({
    x: Math.max(8, Math.round((window.innerWidth - size.w - leftExtra) / 2)) + leftExtra,
    y: 80,
  }));
  const extraRef = useRef(leftExtra);
  extraRef.current = leftExtra;
  const dragRef = useRef<{ sx: number; sy: number; ox: number; oy: number } | null>(
    null
  );
  const movedRef = useRef(false);

  const report = () => {
    const card = document.getElementById(id);
    if (!card) return;
    const r = card.getBoundingClientRect();
    onRect({
      x: Math.round(r.left),
      y: Math.round(r.top),
      w: Math.round(r.width),
      h: Math.round(r.height),
    });
  };

  // 位置变化后上报矩形（挂载 / 居中校正）
  useEffect(() => {
    // 缩放中也实时上报：弹窗变大后光标可能落在旧命中区外，不上报会被判为穿透
    if (dragRef.current) return;
    report();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pos, size, leftExtra]);

  // 卸载：撤销本弹窗的命中区（多个弹窗可同时打开，各自上报各自的矩形）
  useEffect(() => {
    return () => onRect(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 居中：挂载时窗口可能还是顶部条带（全屏化异步完成），先按 screen 估算，
  // window resize（全屏化完成）后按实际窗口尺寸精算
  useEffect(() => {
    const slot = takeSlot(sid);
    const center = (useScreen: boolean) => {
      if (movedRef.current) return;
      const card = document.getElementById(id);
      const h = card?.offsetHeight ?? 0;
      if (!h) return;
      const viewH = useScreen ? window.screen.height : window.innerHeight;
      const viewW = window.innerWidth;
      const w = card?.offsetWidth || width;
      const x0 = Math.max(8, Math.round((viewW - w) / 2));
      const y0 = Math.max(8, Math.round((viewH - h) / 2));
      // 同类弹窗按槽位向右下错开；超出可视区就在可用范围内回绕
      const off = slot * CASCADE;
      const roomX = Math.max(0, viewW - w - 8 - x0);
      const roomY = Math.max(0, viewH - h - 8 - y0);
      setPos({
        x: x0 + (roomX > 0 ? off % (roomX + 1) : 0) + extraRef.current,
        y: y0 + (roomY > 0 ? off % (roomY + 1) : 0),
      });
    };
    center(true);
    const onResize = () => center(false);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      releaseSlot(sid, slot);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    const onDown = (e: MouseEvent) => {
      if (!closeOnOutside) return;
      const t = e.target;
      // 面板内的点击不关；日期时间选择面板是 portal 到 body 的，也算「弹窗内」
      if (t instanceof Element && (t.closest(".panel") || t.closest(".dt-pop"))) return;
      onClose();
    };
    const t = window.setTimeout(() => {
      window.addEventListener("keydown", onKey);
      if (closeOnOutside) window.addEventListener("mousedown", onDown);
    }, 80);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onDown);
    };
  }, [onClose, closeOnOutside]);

  const onHeadDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest("button")) return;
    const card = document.getElementById(id);
    if (!card) return;
    const r = card.getBoundingClientRect();
    dragRef.current = { sx: e.clientX, sy: e.clientY, ox: r.left + leftExtra, oy: r.top };
    movedRef.current = true;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onHeadMove = (e: React.PointerEvent) => {
    const d = dragRef.current;
    const card = document.getElementById(id);
    if (!d || !card) return;
    setPos({
      x: Math.max(
        8 + leftExtra,
        Math.min(window.innerWidth - card.offsetWidth - 8 + leftExtra, d.ox + e.clientX - d.sx)
      ),
      y: Math.max(4, Math.min(window.innerHeight - card.offsetHeight - 8, d.oy + e.clientY - d.sy)),
    });
  };
  const onHeadUp = () => {
    if (!dragRef.current) return;
    dragRef.current = null;
    report();
  };

  // ---------- 角落缩放 ----------
  const onResizeDown = (corner: Corner) => (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const card = document.getElementById(id);
    if (!card) return;
    const r = card.getBoundingClientRect();
    resizeRef.current = {
      corner,
      sx: e.clientX,
      sy: e.clientY,
      // 只缩放主内容区：左侧额外宽度固定不变
      x0: r.left + leftExtra,
      y0: r.top,
      w0: r.width - leftExtra,
      h0: r.height,
    };
    movedRef.current = true; // 用户摆弄过，窗口 resize 时不再自动居中
    setResizing(corner);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* 指针已失效 */
    }
  };
  const onResizeMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = resizeRef.current;
    if (!d) return;
    const dx = e.clientX - d.sx;
    const dy = e.clientY - d.sy;
    const left = d.corner === "tl" || d.corner === "bl"; // 左侧两角：右边缘固定
    const top = d.corner === "tl" || d.corner === "tr"; // 上侧两角：下边缘固定
    // 宽：左角往左拖变宽，右角往右拖变宽；钳到最小值与可视区内
    const maxW = left ? d.x0 + d.w0 - leftExtra - 8 : window.innerWidth - d.x0 - 8;
    const maxH = top ? d.y0 + d.h0 - 4 : window.innerHeight - d.y0 - 8;
    const w = Math.round(Math.max(MIN_W, Math.min(maxW, left ? d.w0 - dx : d.w0 + dx)));
    const h = Math.round(Math.max(MIN_H, Math.min(maxH, top ? d.h0 - dy : d.h0 + dy)));
    setSize({ w, h });
    setPos({
      x: left ? d.x0 + d.w0 - w : d.x0,
      y: top ? d.y0 + d.h0 - h : d.y0,
    });
  };
  const onResizeUp = () => {
    if (!resizeRef.current) return;
    resizeRef.current = null;
    setResizing(null);
    report();
    setSize((s) => {
      if (s.h != null) {
        try {
          localStorage.setItem(sizeKey(sid), JSON.stringify({ w: s.w, h: s.h }));
        } catch {
          /* 存不下就算了 */
        }
      }
      return s;
    });
  };
  // 双击角落：恢复默认尺寸（高度随内容）
  const onResizeReset = () => {
    try {
      localStorage.removeItem(sizeKey(sid));
    } catch {
      /* ignore */
    }
    setSize({ w: width, h: null });
  };

  const handle = (corner: Corner) => (
    <div
      key={corner}
      className={"wdlg-resize " + corner + (resizing === corner ? " active" : "")}
      onPointerDown={onResizeDown(corner)}
      onPointerMove={onResizeMove}
      onPointerUp={onResizeUp}
      onPointerCancel={onResizeUp}
      onDoubleClick={onResizeReset}
    />
  );

  return (
    <div className="wdlg-wrap" style={{ zIndex: BASE_Z + (z ?? 0) }}>
      <div
        className={
          "card wdlg-card" +
          (size.h != null ? " sized" : "") +
          (resizing ? " resizing" : "")
        }
        id={id}
        style={{
          left: Math.max(8, pos.x - leftExtra),
          top: pos.y,
          width: size.w + leftExtra,
          ...(size.h != null ? { height: size.h } : {}),
        }}
        // 按下即置顶（多个弹窗各占一个层级，点谁谁在上面）
        onPointerDownCapture={() => onFocus?.()}
      >
        <div className="wdlg-inner">
          <div
            className="wdlg-head"
            onPointerDown={onHeadDown}
            onPointerMove={onHeadMove}
            onPointerUp={onHeadUp}
            onPointerCancel={onHeadUp}
          >
            <div className="wdlg-title">{title}</div>
            <div className="wdlg-actions">
              {headRight}
              <button className="wdlg-btn wdlg-close" onClick={onClose} aria-label={t("common.close")}>
                <svg viewBox="0 0 10 10" width="10" height="10" aria-hidden>
                  <path
                    d="M1 1 L9 9 M9 1 L1 9"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                    fill="none"
                  />
                </svg>
              </button>
            </div>
          </div>
          <div className={"wdlg-body" + (bodyClassName ? " " + bodyClassName : "")}>
            {children}
          </div>
        </div>
        {resizable && (
          <>
            {handle("tl")}
            {handle("tr")}
            {handle("bl")}
            {handle("br")}
          </>
        )}
      </div>
    </div>
  );
}
