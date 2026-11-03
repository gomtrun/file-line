import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { HELP_COL1, HELP_COL2, HELP_COL3, type HelpSection } from "../i18n/helpStructure";
import pkg from "../../package.json";

interface Section {
  title: string;
  rows: string[][];
}

const CARD_W = 820;

function Sec({ s }: { s: Section }) {
  return (
    <section className="help-sec">
      <h3>{s.title}</h3>
      {s.rows.map(([k, v]) => (
        <div className="help-row" key={k}>
          <div className="help-k">{k}</div>
          <div className="help-v">{v}</div>
        </div>
      ))}
    </section>
  );
}

export default function HelpDialog({
  onRect,
  onDragStart,
  onDragEnd,
  onClose,
}: {
  /** 弹窗矩形变化（挂载 + 拖动结束），驱动 Rust 端点击命中区上报 */
  onRect: (r: { x: number; y: number; w: number; h: number }) => void;
  /** 拖动开始：强制窗口非穿透（全屏窗口下拖动中命中区可能滞后） */
  onDragStart: () => void;
  /** 拖动结束：恢复命中区驱动 */
  onDragEnd: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();

  // 三栏内容（行数相近，避免出现滚动条）——文案经 i18n 渲染
  const toSec = (s: HelpSection): Section => ({
    title: t(s.titleKey),
    rows: s.rows.map(([k, v]) => [t(k), t(v)] as [string, string]),
  });
  const COL1 = HELP_COL1.map(toSec);
  const COL2 = HELP_COL2.map(toSec);
  const COL3 = HELP_COL3.map(toSec);

  // 弹窗位置：屏幕居中（挂载时窗口可能尚未完成全屏化，先按屏幕尺寸估算，
  // resize 后精算），拖动标题栏移动（clamp 在全屏窗口内）
  const [pos, setPos] = useState(() => ({
    x: Math.max(8, Math.round((window.innerWidth - CARD_W) / 2)),
    y: Math.max(4, Math.round((window.screen.height - 600) / 2)), // 高度先估算，量到实际值后校正
  }));
  const dragRef = useRef<{ sx: number; sy: number; ox: number; oy: number } | null>(null);
  const movedRef = useRef(false); // 用户拖动过后不再自动居中

  // 位置变化后上报矩形（挂载 / 居中校正），驱动 Rust 端点击命中区
  useEffect(() => {
    if (dragRef.current) return; // 拖动中不上报，结束时统一上报
    const card = document.getElementById("help-card");
    if (card) {
      const r = card.getBoundingClientRect();
      onRect({
        x: Math.round(r.left),
        y: Math.round(r.top),
        w: Math.round(r.width),
        h: Math.round(r.height),
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pos]);

  // 屏幕居中：挂载时窗口可能还是顶部条带（全屏化是异步的），先用 screen 尺寸
  // 加实际卡片高度校正；窗口 resize（全屏化完成）后按窗口尺寸精算
  useEffect(() => {
    const center = (useScreen: boolean) => {
      if (movedRef.current) return;
      const card = document.getElementById("help-card");
      const h = card?.offsetHeight ?? 0;
      if (!h) return;
      const viewH = useScreen ? window.screen.height : window.innerHeight;
      setPos({
        x: Math.max(8, Math.round((window.innerWidth - CARD_W) / 2)),
        y: Math.max(4, Math.round((viewH - h) / 2)),
      });
    };
    center(true);
    const onResize = () => center(false);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // Esc / 点击弹窗外部关闭
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    const onDown = (e: MouseEvent) => {
      // 弹窗与晾衣绳面板（卡片 / 菜单等）内的点击不关闭——阅读说明期间
      // 卡片交互保持可用；穿透区域的点击到不了 WebView，能走到这里的
      // 只有强制捕获期间点到的窗口空白
      const t = e.target;
      if (t instanceof Element && t.closest(".panel")) return;
      onClose();
    };
    // 延迟挂载，避免吞掉触发本次弹窗的事件
    const t = window.setTimeout(() => {
      window.addEventListener("keydown", onKey);
      window.addEventListener("mousedown", onDown);
    }, 80);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onDown);
    };
  }, [onClose]);

  const onHeadDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest("button")) return; // 关闭按钮不触发拖动
    const card = document.getElementById("help-card");
    if (!card) return;
    const r = card.getBoundingClientRect();
    dragRef.current = { sx: e.clientX, sy: e.clientY, ox: r.left, oy: r.top };
    movedRef.current = true; // 用户自己定位后，resize 不再重置位置
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    onDragStart();
  };
  const onHeadMove = (e: React.PointerEvent) => {
    const d = dragRef.current;
    const card = document.getElementById("help-card");
    if (!d || !card) return;
    const x = Math.max(
      8,
      Math.min(window.innerWidth - card.offsetWidth - 8, d.ox + e.clientX - d.sx),
    );
    const y = Math.max(
      4,
      Math.min(window.innerHeight - card.offsetHeight - 8, d.oy + e.clientY - d.sy),
    );
    setPos({ x, y });
  };
  const onHeadUp = () => {
    if (!dragRef.current) return;
    dragRef.current = null;
    onDragEnd();
    // 拖动结束：上报最终矩形，更新点击命中区
    const card = document.getElementById("help-card");
    if (card) {
      const r = card.getBoundingClientRect();
      onRect({
        x: Math.round(r.left),
        y: Math.round(r.top),
        w: Math.round(r.width),
        h: Math.round(r.height),
      });
    }
  };

  return (
    <div className="help-wrap">
      <div
        className="card help-card"
        id="help-card"
        style={{ left: pos.x, top: pos.y }}
      >
        <button className="card-x help-x" onClick={onClose} aria-label={t("common.close")}>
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
        <div className="help-inner">
          <div
            className="help-head"
            onPointerDown={onHeadDown}
            onPointerMove={onHeadMove}
            onPointerUp={onHeadUp}
            onPointerCancel={onHeadUp}
          >
            <div className="help-title">
              {t("help.title")}
              <span className="help-ver">（v{pkg.version}）</span>
            </div>
            <div className="help-sub">{t("help.sub")}</div>
          </div>
          <div className="help-body">
            <div className="help-cols">
              <div className="help-col">
                {COL1.map((s) => (
                  <Sec s={s} key={s.title} />
                ))}
              </div>
              <div className="help-col">
                {COL2.map((s) => (
                  <Sec s={s} key={s.title} />
                ))}
              </div>
              <div className="help-col">
                {COL3.map((s) => (
                  <Sec s={s} key={s.title} />
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
