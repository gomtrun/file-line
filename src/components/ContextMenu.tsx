import { useEffect, useRef } from "react";

export interface MenuItemDef {
  label?: string;
  onClick?: () => void;
  danger?: boolean;
  bold?: boolean;
  separator?: boolean;
  disabled?: boolean;
}

export interface MenuState {
  x: number;
  y: number;
  items: MenuItemDef[];
}

export default function ContextMenu({
  menu,
  onClose,
  z,
}: {
  menu: MenuState | null;
  onClose: () => void;
  /** 层级覆盖（在编辑弹窗之上弹出时用） */
  z?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // 调用方常传内联箭头函数：用 ref 取最新值，避免每次重渲染都重新挂监听（期间有 60ms 空窗）
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!menu) return;
    const close = (e: Event) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onCloseRef.current();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCloseRef.current();
    };
    // 点到窗口以外（主窗口是点击穿透的透明层，外部点击不会产生任何鼠标事件）：窗口失焦即关闭
    const onBlur = () => onCloseRef.current();
    // 延迟挂载，避免吞掉触发本次菜单的 mouseup/click。
    // 用捕获阶段的 pointerdown：内部元素 stopPropagation 或对 pointerdown preventDefault
    // （会吞掉后续 mousedown）时也能收到，左 / 右键都算
    const t = window.setTimeout(() => {
      window.addEventListener("pointerdown", close, true);
      window.addEventListener("keydown", onKey);
      window.addEventListener("contextmenu", close, true);
      window.addEventListener("blur", onBlur);
    }, 60);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener("pointerdown", close, true);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("contextmenu", close, true);
      window.removeEventListener("blur", onBlur);
    };
  }, [menu]);

  if (!menu) return null;

  // 宽度方向约束；高度方向由 App 在菜单打开时临时加高窗口容纳
  const maxX = window.innerWidth - 230;
  const x = Math.min(menu.x, Math.max(8, maxX));
  const y = Math.max(8, menu.y);

  return (
    <div className="ctx-menu glass-strong" ref={ref} style={{ left: x, top: y, zIndex: z }}>
      {menu.items.map((it, i) =>
        it.separator ? (
          <div className="ctx-sep" key={i} />
        ) : (
          <button
            key={i}
            className={"ctx-item" + (it.danger ? " danger" : "") + (it.bold ? " bold" : "")}
            disabled={it.disabled}
            onClick={() => {
              onClose();
              it.onClick?.();
            }}
          >
            <span>{it.label}</span>
          </button>
        )
      )}
    </div>
  );
}
