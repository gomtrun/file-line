import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api";

/**
 * 「选择触发区域」窗口（托盘菜单打开，铺满屏幕顶部）。
 * 顶部框选条宽度 = 屏幕宽度：按住鼠标横向拖动框选 X 区间，
 * 拖动两侧手柄微调、拖动选区整体平移。只关心 X 轴。
 * 确认后鼠标仅在该区间内悬停 / 拖入时才唤出晾衣绳。
 */

type Range = [number, number];
type DragMode =
  | { kind: "new"; anchor: number }
  | { kind: "left" }
  | { kind: "right" }
  | { kind: "move"; offset: number; width: number };

/** 手柄命中半径（逻辑像素） */
const HANDLE_PX = 8;
/** 最小选区宽度（比例），与 Rust normalize_range 的 0.01 对齐 */
const MIN_W = 0.01;

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

export default function TriggerPicker() {
  const { t } = useTranslation();
  const [range, setRange] = useState<Range>([0, 1]);
  const [dragging, setDragging] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  const modeRef = useRef<DragMode | null>(null);

  useEffect(() => {
    api
      .getTriggerRange()
      .then(([a, b]) => setRange([a, b]))
      .catch(() => {});
  }, []);

  const confirm = useCallback(() => {
    let [a, b] = range;
    if (b - a < MIN_W) [a, b] = [0, 1];
    void api.setTriggerRange(a, b);
  }, [range]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") void api.closeTriggerPicker();
      else if (e.key === "Enter") confirm();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [confirm]);

  const fracAt = (clientX: number) => {
    const el = boxRef.current;
    if (!el) return 0;
    const r = el.getBoundingClientRect();
    return r.width > 0 ? clamp01((clientX - r.left) / r.width) : 0;
  };

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const el = boxRef.current;
    if (!el) return;
    const w = el.getBoundingClientRect().width || 1;
    const f = fracAt(e.clientX);
    const [a, b] = range;
    const near = HANDLE_PX / w;
    if (Math.abs(f - a) <= near) modeRef.current = { kind: "left" };
    else if (Math.abs(f - b) <= near) modeRef.current = { kind: "right" };
    else if (f > a && f < b) modeRef.current = { kind: "move", offset: f - a, width: b - a };
    else {
      modeRef.current = { kind: "new", anchor: f };
      setRange([f, f]);
    }
    el.setPointerCapture(e.pointerId);
    setDragging(true);
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const m = modeRef.current;
    if (!m) return;
    const f = fracAt(e.clientX);
    setRange(([a, b]) => {
      switch (m.kind) {
        case "new":
          return f < m.anchor ? [f, m.anchor] : [m.anchor, f];
        case "left":
          return f <= b ? [f, b] : [b, f];
        case "right":
          return f >= a ? [a, f] : [f, a];
        case "move": {
          const s = Math.min(1 - m.width, Math.max(0, f - m.offset));
          return [s, s + m.width];
        }
      }
    });
  };

  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const m = modeRef.current;
    modeRef.current = null;
    setDragging(false);
    boxRef.current?.releasePointerCapture(e.pointerId);
    // 原地单击（未拖出有效宽度）视为放弃本次框选，恢复全宽
    if (m?.kind === "new") {
      setRange(([a, b]) => (b - a < MIN_W ? [0, 1] : [a, b]));
    }
  };

  const [a, b] = range;
  const screenPx = Math.round(window.innerWidth * window.devicePixelRatio);
  const isFull = a <= 0 && b >= 1;
  const label = isFull
    ? t("triggerPicker.full")
    : `${Math.round(a * screenPx)}px – ${Math.round(b * screenPx)}px  (${Math.round(
        (b - a) * 100,
      )}%)`;

  return (
    <div className="tp-root">
      <div
        ref={boxRef}
        className={`tp-box${dragging ? " dragging" : ""}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      >
        <div className="tp-dim" style={{ left: 0, width: `${a * 100}%` }} />
        <div className="tp-dim" style={{ left: `${b * 100}%`, right: 0 }} />
        <div
          className="tp-sel"
          style={{ left: `${a * 100}%`, width: `${(b - a) * 100}%` }}
        >
          <span className="tp-handle left" />
          <span className="tp-handle right" />
          <span className="tp-label">{label}</span>
        </div>
      </div>
      <div className="tp-bar">
        <span className="tp-hint">{t("triggerPicker.hint")}</span>
        <button className="tp-btn" onClick={() => void api.closeTriggerPicker()}>
          {t("triggerPicker.cancel")}
        </button>
        <button className="tp-btn" onClick={() => setRange([0, 1])}>
          {t("triggerPicker.reset")}
        </button>
        <button className="tp-btn primary" onClick={confirm}>
          {t("triggerPicker.confirm")}
        </button>
      </div>
    </div>
  );
}
