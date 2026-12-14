import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import Clothespin from "./Clothespin";
import { Spring } from "../spring";
import {
  entryCardWidth,
  entryImgHeight,
  REVEAL_BASE,
  ropeY,
  PIN_ABOVE,
  SizeKey,
} from "../layout";

interface Props {
  width: number;
  size: SizeKey;
  x: number;
  tilt: number;
  zIndex: number;
  /** 左侧（相机）：开始区域截图 */
  onShot: (e: React.MouseEvent) => void;
  /** 右侧弧线·上（便笺）：新增便笺 */
  onNote: (e: React.MouseEvent) => void;
  /** 右侧弧线·中（笔记本）：打开便笺管理器 */
  onNotebook: (e: React.MouseEvent) => void;
  /** 右侧弧线·下（使用说明）：弹出使用说明 */
  onHelp: (e: React.MouseEvent) => void;
}

// 便笺管理入口卡片：与普通卡片同款视觉（衣夹 + 木框卡），
// 卡面内四个圆形气泡，按手表应用簇排布：左侧大圆（截图），
// 右侧三个小圆沿大圆同心弧自上而下排列——便笺 / 笔记本 / 使用说明；
// 移入的气泡微放大，其余收小并被推开（见 styles.css）。
// 常驻绳尾，只响应点击：
// 不支持右键（吞掉原生菜单）、不能拖动 / 重排 / 取下。
export default function EntryCard({
  width,
  size,
  x,
  tilt,
  zIndex,
  onNote,
  onShot,
  onNotebook,
  onHelp,
}: Props) {
  const { t } = useTranslation();
  const rotRef = useEntrySwing(tilt);

  const cw = entryCardWidth(size);
  const pinY = ropeY(x, width) - PIN_ABOVE;

  return (
    <div
      className="pegged-slot entry-slot"
      data-x={x}
      style={{
        left: x - cw / 2,
        top: pinY,
        ["--card-w" as string]: `${cw}px`,
        // 单张图高度：layout.ts 统一计算（含条带窗口容量钳制），CSS 直接取用
        ["--entry-img-h" as string]: `${entryImgHeight(size)}px`,
        zIndex,
      }}
    >
      <div className="pegged-dock">
        <div className="pegged-rot" ref={rotRef}>
          <Clothespin />
          <div
            className="card entry-card"
            onContextMenu={(e) => e.preventDefault()}
          >
            <div className="entry-imgs">
              <div className="entry-cluster">
                <div
                  className="entry-img-btn shot"
                  title={t("entry.camera")}
                  onClick={onShot}
                >
                  <span className="entry-bubble">
                    <img src="/camera.png" alt={t("entry.camera")} draggable={false} />
                  </span>
                </div>
                <div
                  className="entry-img-btn note"
                  title={t("entry.note")}
                  onClick={onNote}
                >
                  <span className="entry-bubble">
                    <img src="/note.png" alt={t("entry.note")} draggable={false} />
                  </span>
                </div>
                <div
                  className="entry-img-btn book"
                  title={t("entry.notebook")}
                  onClick={onNotebook}
                >
                  <span className="entry-bubble">
                    <img src="/notebook.png" alt={t("entry.notebook")} draggable={false} />
                  </span>
                </div>
                <div
                  className="entry-img-btn help"
                  title={t("entry.help")}
                  onClick={onHelp}
                >
                  <span className="entry-bubble">
                    <img src="/help.png" alt={t("entry.help")} draggable={false} />
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/** 入口卡片：入场摆动 + 阵风 + 揭幕，返回旋转层 ref */
export function useEntrySwing(tilt: number) {
  const rotRef = useRef<HTMLDivElement>(null);

  // 入场摆动 + 阵风 + 揭幕（与普通卡片同一节奏）
  useEffect(() => {
    const el = rotRef.current;
    if (!el) return;
    const spring = new Spring(
      16,
      (v) => {
        el.style.transform = `rotate(${(tilt + v).toFixed(3)}deg)`;
      },
      46,
      2.6
    );
    const t = window.setTimeout(() => spring.to(0), 30);
    const onGust = (e: Event) => {
      const d = (e as CustomEvent<number>).detail;
      spring.nudge(d * (Math.random() > 0.5 ? 1 : -1));
    };
    window.addEventListener("gust", onGust);
    let revealTimer = 0;
    const onReveal = () => {
      revealTimer = window.setTimeout(() => {
        spring.nudge((28 + Math.random() * 14) * (Math.random() > 0.5 ? 1 : -1));
      }, REVEAL_BASE);
    };
    window.addEventListener("rope-reveal", onReveal);
    return () => {
      window.clearTimeout(t);
      window.clearTimeout(revealTimer);
      window.removeEventListener("gust", onGust);
      window.removeEventListener("rope-reveal", onReveal);
      spring.destroy();
    };
  }, [tilt]);
  return rotRef;
}
