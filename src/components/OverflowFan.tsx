import type { CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import type { Item } from "../types";
import {
  cardWidth,
  countdownCardHeight,
  itemWidth,
  noteCardHeight,
  photoMaxHeight,
  todoCardHeight,
  SizeKey,
} from "../layout";
import CardContent from "./CardContent";

// 折叠区：挂不下的卡片按普通卡片尺寸小角度叠放，滚轮滚动来移动可见窗口。
// 唤出晾衣绳时随面板滑入一起出现（与卡片/绳同一节奏，无单独浮现动画）。
export default function OverflowFan({
  items,
  x,
  size,
  anchor = "tail",
}: {
  items: Item[];
  x: number;
  size: SizeKey;
  /** 贴近可见窗口的一端：左侧折叠区取尾部，右侧折叠区取头部 */
  anchor?: "head" | "tail";
}) {
  const { t } = useTranslation();
  const hasItems = items.length > 0;

  if (!hasItems) return null;

  // 叠放的卡片（最多 3 张，小角度错开模拟叠放）。
  // 取「贴近可见窗口」的 3 张而不是列表末尾的 3 张——滚动时折叠区从窗口
  // 一侧增减，贴窗口取样才能每滚一格换一批，否则右侧堆叠会一直展示
  // 绳尾固定的几张、顶张永远不变。
  // 顶张 = 最贴近可见窗口的那张（刚折出去 / 最先回挂的），zIndex 最高：
  //   左侧（tail）取尾部自然序；右侧（head）取头部后反序。
  // 入口卡片常驻绳尾：右侧取头部反序后它自然排在最前 = 垫在最底层
  const stack =
    anchor === "head" ? items.slice(0, 3).reverse() : items.slice(-3);
  const angles = [-8, -2, 5];

  const style = {
    left: x,
    "--card-w": `${cardWidth(size)}px`,
    "--photo-h": `${photoMaxHeight(size)}px`,
  } as CSSProperties;

  return (
    <div className="fan-zone" style={style}>
      <div className="fan-stack" aria-label={t("fan.count", { n: items.length })}>
        {stack.map((it, i) => {
          const ang = angles[(stack.length - 1 - i) % angles.length];
          // 便笺预览：纸面高度固定为绳上便笺卡的高度（--fan-h 传给 CSS），
          // 不随文字长短伸缩；待办卡同理（只展示标题）；其余卡片维持内容自适应
          const isWide = it.kind === "note" || it.kind === "todo" || it.kind === "countdown";
          const fanH =
            it.kind === "note"
              ? noteCardHeight(size)
              : it.kind === "todo"
                ? todoCardHeight(size)
                : it.kind === "countdown"
                  ? countdownCardHeight(size)
                  : 0;
          return (
            <div
              className={
                "fan-card" + (isWide ? " fan-card-note" : "") + (it.kind === "todo" || it.kind === "countdown" ? " fan-card-todo" : "")
              }
              key={it.id}
              style={{
                transform: `rotate(${ang}deg) translateY(${Math.abs(ang) * 0.6}px)`,
                zIndex: i + 1,
                ...(isWide ? { ["--fan-h"]: `${fanH}px` } : {}),
                // 图片卡宽按宽高比变化（上限 2 倍），其余与 fan-zone 默认同宽
                ["--card-w" as string]: `${itemWidth(it, size)}px`,
              }}
            >
              <CardContent item={it} />
            </div>
          );
        })}
        <div className="fan-badge">+{items.length}</div>
      </div>
    </div>
  );
}
