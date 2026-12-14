import type { CSSProperties } from "react";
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

// 多选夹子拖拽时跟随鼠标的「聚拢卡片堆」：与折叠堆叠同款视觉（.fan-card），
// 最多叠 3 张 + 张数徽章；纯展示、不吃鼠标事件
export default function GroupGhost({
  items,
  x,
  y,
  size,
}: {
  items: Item[];
  x: number;
  y: number;
  size: SizeKey;
}) {
  if (!items.length) return null;
  const stack = items.slice(-3);
  const angles = [-8, -2, 5];
  const style = {
    left: x,
    top: y,
    "--card-w": `${cardWidth(size)}px`,
    "--photo-h": `${photoMaxHeight(size)}px`,
  } as CSSProperties;
  return (
    <div className="group-ghost" style={style}>
      <div className="group-ghost-stack">
        {stack.map((it, i) => {
          const ang = angles[(stack.length - 1 - i) % angles.length];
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
              key={it.id}
              className={
                "fan-card" +
                (isWide ? " fan-card-note" : "") +
                (it.kind === "todo" || it.kind === "countdown" ? " fan-card-todo" : "")
              }
              style={{
                transform: `rotate(${ang}deg) translateY(${Math.abs(ang) * 0.6}px)`,
                zIndex: i + 1,
                ...(isWide ? { ["--fan-h" as string]: `${fanH}px` } : {}),
                ["--card-w" as string]: `${itemWidth(it, size)}px`,
              }}
            >
              <CardContent item={it} />
            </div>
          );
        })}
        <div className="fan-badge">{items.length}</div>
      </div>
    </div>
  );
}
