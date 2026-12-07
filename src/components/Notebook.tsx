import { useEffect, useRef, useState } from "react";
import { confirm } from "@tauri-apps/plugin-dialog";
import { useTranslation } from "react-i18next";
import i18next from "i18next";
import WindowDialog, { type Rect } from "./WindowDialog";
import ImageEditor from "./ImageEditor";
import RichText from "./RichText";
import { stripImages } from "../inlineImages";
import type { Note, Todo, Countdown, TrashEntry } from "../types";
import TodoFields, { todoDraftOf } from "./TodoFields";
import CountdownFields, {
  countdownDraftOf,
  formatRemaining,
} from "./CountdownFields";

function stamp(t: number): string {
  const d = new Date(t);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** 待办行的时间展示：有开始时间则显示时间段，否则显示修改时间 */
function todoStamp(t: Todo): string {
  if (t.startAt) {
    const s = stamp(t.startAt);
    return t.endAt ? `${s} ~ ${stamp(t.endAt).slice(6)}` : s;
  }
  return stamp(t.updatedAt);
}

/** 倒计时行的展示：截止时间 + 实时剩余（渐近：不足天不展示天） */
function countdownStamp(c: Countdown): string {
  const left = c.endAt - Date.now();
  const due = stamp(c.endAt);
  if (!c.endAt) return stamp(c.updatedAt);
  return left <= 0
    ? i18next.t("cd.stampOver", { due })
    : i18next.t("cd.stampLeft", { due, left: formatRemaining(left) });
}

/** 列表预览：取首个非空行，最多 24 字 */
function preview(text: string): string {
  const line = stripImages(text || "", `[${i18next.t("ed.image")}]`).split(/\r?\n/).find((l) => l.trim().length > 0);
  const s = (line ?? "").trim();
  if (!s) return i18next.t("common.noContent");
  return s.length > 24 ? s.slice(0, 24) + "…" : s;
}

// 创建时间（老数据没有 createdAt，回落到 updatedAt）
const createdOf = (n: Note | Todo | Countdown): number =>
  n.createdAt ?? n.updatedAt ?? 0;

// ---------- 图标（1024 网格，fill 走 currentColor 以便跟随文字色） ----------
const P = { fill: "currentColor" } as const;

/** 置顶（图钉） */
function IconPin() {
  return (
    <svg viewBox="0 0 1024 1024" width="15" height="15" aria-hidden>
      <path
        d="M911.15102 323.918367L689.632653 102.4c-18.808163-18.808163-50.155102-20.897959-71.053061-2.089796l-267.493878 229.877551-96.130612 14.628572c-6.269388 0-12.538776 4.179592-16.718367 8.359183l-58.514286 58.514286c-20.897959 20.897959-20.897959 54.334694 0 73.142857l152.555102 152.555102L125.387755 844.277551c-12.538776 12.538776-12.538776 31.346939 0 43.885714 6.269388 6.269388 14.628571 10.44898 20.897959 10.44898s16.718367-2.089796 22.987755-8.359184l204.8-204.8 152.555102 152.555102c10.44898 10.44898 22.987755 14.628571 37.616327 14.628572s27.167347-6.269388 37.616326-14.628572l58.514286-58.514285c4.179592-4.179592 8.359184-10.44898 8.359184-16.718368l14.628571-96.130612 227.787755-267.493878c18.808163-25.077551 18.808163-56.42449 0-75.232653zM631.118367 629.028571c-4.179592 4.179592-6.269388 10.44898-6.269387 14.628572l-14.628572 94.040816-45.97551 45.97551-334.367347-334.367347 43.885714-43.885714 94.040817-14.628571c6.269388 0 10.44898-4.179592 14.628571-6.269388l269.583674-229.877551 206.889795 206.889796-227.787755 267.493877z"
        {...P}
      />
    </svg>
  );
}

/** 挂起（挂到绳子上） */
function IconHang() {
  return (
    <svg viewBox="0 0 1024 1024" width="15" height="15" aria-hidden>
      <path
        d="M823.466667 512H578.133333v-187.733333c0-66.133333-53.333333-119.466667-117.333333-119.466667s-117.333333 53.333333-117.333333 119.466667v296.533333l-21.333334-21.333333c-46.933333-46.933333-121.6-46.933333-168.533333-2.133334s-44.8 121.6 2.133333 168.533334l174.933334 174.933333c6.4 6.4 14.933333 8.533333 23.466666 8.533333 8.533333 0 17.066667-2.133333 23.466667-8.533333 12.8-12.8 12.8-32 0-44.8l-174.933333-174.933333c-21.333333-21.333333-23.466667-57.6-2.133334-76.8 21.333333-21.333333 55.466667-19.2 76.8 2.133333l74.666667 74.666667c12.8 12.8 32 12.8 44.8 0 6.4-6.4 8.533333-14.933333 8.533333-23.466667V326.4c0-29.866667 23.466667-55.466667 53.333334-55.466667s53.333333 25.6 53.333333 55.466667v219.733333c0 17.066667 14.933333 32 32 32h277.333333c6.4 0 10.666667 6.4 10.666667 12.8V917.333333c0 17.066667 14.933333 32 32 32S896 934.4 896 917.333333V586.666667c2.133333-40.533333-32-74.666667-72.533333-74.666667z"
        {...P}
      />
      <path
        d="M266.666667 330.666667c17.066667 0 32-14.933333 32-32 0-87.466667 72.533333-160 160-160S618.666667 211.2 618.666667 298.666667c0 17.066667 14.933333 32 32 32S682.666667 315.733333 682.666667 298.666667c0-123.733333-100.266667-224-224-224S234.666667 174.933333 234.666667 298.666667c0 17.066667 14.933333 32 32 32z"
        {...P}
      />
    </svg>
  );
}

/** 删除 */
function IconTrash() {
  return (
    <svg viewBox="0 0 1024 1024" width="15" height="15" aria-hidden>
      <path
        d="M874.666667 241.066667h-202.666667V170.666667c0-40.533333-34.133333-74.666667-74.666667-74.666667h-170.666666c-40.533333 0-74.666667 34.133333-74.666667 74.666667v70.4H149.333333c-17.066667 0-32 14.933333-32 32s14.933333 32 32 32h53.333334V853.333333c0 40.533333 34.133333 74.666667 74.666666 74.666667h469.333334c40.533333 0 74.666667-34.133333 74.666666-74.666667V305.066667H874.666667c17.066667 0 32-14.933333 32-32s-14.933333-32-32-32zM416 170.666667c0-6.4 4.266667-10.666667 10.666667-10.666667h170.666666c6.4 0 10.666667-4.266667 10.666667 10.666667v70.4h-192V170.666667z m341.333333 682.666666c0 6.4-4.266667 10.666667-10.666666 10.666667H277.333333c-6.4 0-10.666667-4.266667-10.666666-10.666667V309.333333h490.666666V853.333333z"
        {...P}
      />
      <path
        d="M426.666667 736c17.066667 0 32-14.933333 32-32V490.666667c0-17.066667-14.933333-32-32-32s-32 14.933333-32 32v213.333333c0 17.066667 14.933333 32 32 32zM597.333333 736c17.066667 0 32-14.933333 32-32V490.666667c0-17.066667-14.933333-32-32-32s-32 14.933333-32 32v213.333333c0 17.066667 14.933333 32 32 32z"
        {...P}
      />
    </svg>
  );
}

/** 拖拽排序把手 */
function IconDrag() {
  return (
    <svg viewBox="0 0 1024 1024" width="13" height="13" aria-hidden>
      <path d="M362.666667 192m-64 0a64 64 0 1 0 128 0 64 64 0 1 0-128 0Z" {...P} />
      <path d="M661.333333 192m-64 0a64 64 0 1 0 128 0 64 64 0 1 0-128 0Z" {...P} />
      <path d="M362.666667 512m-64 0a64 64 0 1 0 128 0 64 64 0 1 0-128 0Z" {...P} />
      <path d="M661.333333 512m-64 0a64 64 0 1 0 128 0 64 64 0 1 0-128 0Z" {...P} />
      <path d="M362.666667 832m-64 0a64 64 0 1 0 128 0 64 64 0 1 0-128 0Z" {...P} />
      <path d="M661.333333 832m-64 0a64 64 0 1 0 128 0 64 64 0 1 0-128 0Z" {...P} />
    </svg>
  );
}

/** 新增便笺 */
function IconNew() {
  return (
    <svg viewBox="0 0 1024 1024" width="14" height="14" aria-hidden>
      <path
        d="M853.333333 501.333333c-17.066667 0-32 14.933333-32 32v320c0 6.4-4.266667 10.666667-10.666666 10.666667H170.666667c-6.4 0-10.666667-4.266667-10.666667-10.666667V213.333333c0-6.4 4.266667-10.666667 10.666667-10.666666h320c17.066667 0 32-14.933333 32-32s-14.933333-32-32-32H170.666667c-40.533333 0-74.666667 34.133333-74.666667 74.666666v640c0 40.533333 34.133333 74.666667 74.666667 74.666667h640c40.533333 0 74.666667-34.133333 74.666666-74.666667V533.333333c0-17.066667-14.933333-32-32-32z"
        {...P}
      />
      <path
        d="M405.333333 484.266667l-32 125.866666c-2.133333 10.666667 0 23.466667 8.533334 29.866667 6.4 6.4 14.933333 8.533333 23.466666 8.533333h8.533334l125.866666-32c6.4-2.133333 10.666667-4.266667 14.933334-8.533333l300.8-300.8c38.4-38.4 38.4-102.4 0-140.8-38.4-38.4-102.4-38.4-140.8 0L413.866667 469.333333c-4.266667 4.266667-6.4 8.533333-8.533334 14.933334z m59.733334 23.466666L761.6 213.333333c12.8-12.8 36.266667-12.8 49.066667 0 12.8 12.8 12.8 36.266667 0 49.066667L516.266667 558.933333l-66.133334 17.066667 14.933334-68.266667z"
        {...P}
      />
    </svg>
  );
}

/** 新增待办（方框 + 对勾，fill 走 currentColor 以便跟随文字色） */
function IconTodoNew() {
  return (
    <svg viewBox="0 0 1024 1024" width="14" height="14" aria-hidden>
      <path
        d="M874.666667 501.333333c-17.066667 0-32 14.933333-32 32v298.666667c0 6.4-4.266667 10.666667-10.666667 10.666667H192c-6.4 0-10.666667-4.266667-10.666667-10.666667V192c0-6.4 4.266667-10.666667 10.666667-10.666667h469.333333c17.066667 0 32-14.933333 32-32s-14.933333-32-32-32H192C151.466667 117.333333 117.333333 151.466667 117.333333 192v640c0 40.533333 34.133333 74.666667 74.666667 74.666667h640c40.533333 0 74.666667-34.133333 74.666667-74.666667V533.333333c0-17.066667-14.933333-32-32-32z"
        {...P}
      />
      <path
        d="M940.8 168.533333c-12.8-12.8-32-12.8-44.8 0l-390.4 384-106.666667-106.666666c-12.8-12.8-32-12.8-44.8 0-12.8 12.8-12.8 32 0 44.8l130.133334 128c6.4 6.4 14.933333 8.533333 23.466666 8.533333s17.066667-2.133333 23.466667-8.533333l411.733333-405.333334c8.533333-10.666667 10.666667-32-2.133333-44.8z"
        {...P}
      />
    </svg>
  );
}

/** 完成（打勾） */
function IconCheck() {
  return (
    <svg viewBox="0 0 16 16" width="10" height="10" aria-hidden>
      <path
        d="M2.5 8.6 L6.2 12.3 L13.5 4.4"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      />
    </svg>
  );
}

/** 返回首页（左箭头） */
function IconBack() {
  return (
    <svg viewBox="0 0 1024 1024" width="15" height="15" aria-hidden>
      <path
        d="M384 512L731.733333 202.666667c17.066667-14.933333 19.2-42.666667 4.266667-59.733334-14.933333-17.066667-42.666667-19.2-59.733333-4.266666l-384 341.333333c-10.666667 8.533333-14.933333 19.2-14.933334 32s4.266667 23.466667 14.933334 32l384 341.333333c8.533333 6.4 19.2 10.666667 27.733333 10.666667 12.8 0 23.466667-4.266667 32-14.933333 14.933333-17.066667 14.933333-44.8-4.266667-59.733334L384 512z"
        {...P}
      />
    </svg>
  );
}

/** 清空回收站（垃圾桶 + 波纹） */
function IconEmptyTrash() {
  return (
    <svg viewBox="0 0 1024 1024" width="15" height="15" aria-hidden>
      <path
        d="M901.3 504.8l-76.3-150c-13.4-26.3-40-42.6-69.5-42.6H639c-1.1 0-2-0.9-2-2V120.6c0-31.1-25.3-56.3-56.3-56.3h-90c-31.1 0-56.3 25.3-56.3 56.3v189.6c0 1.1-0.9 2-2 2H315.8c-29.5 0-56.1 16.3-69.5 42.6l-76.3 150c-9.2 18.1-8.4 39.3 2.2 56.6 10.3 16.8 27.9 27 47.4 27.6-4.8 101-38.3 205.9-90.2 279.5-12.5 17.8-14.1 40.8-4.1 60.1 10 19.3 29.7 31.3 51.5 31.3h601.5c35 0 66-23.6 75.2-57.4 15.5-56.5 28.4-107.9 29.4-164.9C884 685 874 636 852.9 589c19-1.1 36.1-11.2 46.2-27.6 10.6-17.3 11.4-38.5 2.2-56.6z m-681.4 25.4l76.3-150c3.8-7.4 11.3-12 19.6-12h116.4c32 0 58-26 58-58V120.6c0-0.1 0.2-0.3 0.3-0.3h90c0.1 0 0.3 0.2 0.3 0.3v189.6c0 32 26 58 58 58h116.4c8.3 0 15.8 4.6 19.6 12l76.3 150c0.2 0.3 0.5 1-0.1 2s-1.3 1-1.7 1H221.7c-0.4 0-1.1 0-1.7-1-0.6-1-0.3-1.7-0.1-2zM827 736.6c-0.9 50.5-12.9 98.3-27.4 151.1-2.6 9.5-11.3 16.2-21.2 16.2H651.8c11.3-22.3 18.5-44 23.1-61.2 7.1-26.7 10.7-53.5 10.6-78-0.1-17.1-15.5-30.1-32.4-27.4-13.6 2.2-23.6 14-23.6 27.8 0.1 42.7-14.1 98.2-42.7 138.8H406.2c15.2-21.7 26.1-43.8 33.6-61.9 10-24.3 17.4-49.7 21.2-72.5 2.8-17-10.4-32.5-27.6-32.5-13.6 0-25.3 9.8-27.6 23.3-2.8 16.6-8.3 37.7-17.7 60.4-10.1 24.6-27.8 58.1-55.6 83.3H176.9c-0.5 0-1.2 0-1.8-1.1-0.6-1.1-0.2-1.6 0.1-2 29.7-42.1 54.8-94.5 72.5-151.4 16.2-52.1 25.7-106.9 28-160.3h514.6C816 635.6 828 684 827 736.6z"
        {...P}
      />
    </svg>
  );
}

/** 还原（回流箭头） */
function IconRestore() {
  return (
    <svg viewBox="0 0 1024 1024" width="15" height="15" aria-hidden>
      <path
        d="M853.333333 245.333333H245.333333l93.866667-93.866666c12.8-12.8 12.8-34.133333 0-46.933334-12.8-12.8-34.133333-12.8-46.933333 0l-145.066667 145.066667c-12.8 12.8-12.8 34.133333 0 46.933333l145.066667 145.066667c6.4 6.4 14.933333 10.666667 23.466666 10.666667s17.066667-4.266667 23.466667-10.666667c12.8-12.8 12.8-34.133333 0-46.933333L256 311.466667h597.333333c6.4 0 10.666667 4.266667 10.666667 10.666666v426.666667c0 6.4-4.266667 10.666667-10.666667 10.666667H170.666667c-17.066667 0-32 14.933333-32 32s14.933333 32 32 32h682.666666c40.533333 0 74.666667-34.133333 74.666667-74.666667V320c0-40.533333-34.133333-74.666667-74.666667-74.666667z"
        {...P}
      />
    </svg>
  );
}

/** 新增倒计时（表盘 icon，与入口卡片同款） */
function IconCountdownNew() {
  return (
    <svg viewBox="0 0 1024 1024" width="14" height="14" aria-hidden>
      <path
        d="M512 74.666667C270.933333 74.666667 74.666667 270.933333 74.666667 512S270.933333 949.333333 512 949.333333 949.333333 753.066667 949.333333 512 753.066667 74.666667 512 74.666667z m0 810.666666c-204.8 0-373.333333-168.533333-373.333333-373.333333S307.2 138.666667 512 138.666667 885.333333 307.2 885.333333 512 716.8 885.333333 512 885.333333z"
        {...P}
      />
      <path
        d="M695.466667 567.466667l-151.466667-70.4V277.333333c0-17.066667-14.933333-32-32-32s-32 14.933333-32 32v238.933334c0 12.8 6.4 23.466667 19.2 29.866666l170.666667 81.066667c4.266667 2.133333 8.533333 2.133333 12.8 2.133333 12.8 0 23.466667-6.4 29.866666-19.2 6.4-14.933333 0-34.133333-17.066666-42.666666z"
        {...P}
      />
    </svg>
  );
}

type TabKey = "all" | "note" | "todo" | "countdown";

const TABS: { key: TabKey; labelKey: string }[] = [
  { key: "all", labelKey: "nb.tabAll" },
  { key: "note", labelKey: "nb.tabNote" },
  { key: "todo", labelKey: "nb.tabTodo" },
  { key: "countdown", labelKey: "nb.tabCountdown" },
];

/** 列表行：便笺 / 待办 / 倒计时混排 */
type Row =
  | { kind: "note"; note: Note }
  | { kind: "todo"; todo: Todo }
  | { kind: "countdown"; countdown: Countdown };

/**
 * 笔记本（便笺 / 待办管理器）：左右布局。
 * 左侧列表顶部三个 Tab（全部 / 便笺 / 待办），右侧为选中项的完整编辑内容。
 * - 全部：便笺与未完成待办按创建时间穿插展示（不展示已完成的待办）
 * - 待办：完成的待办排在最后，已完成的不支持拖拽 / 挂载 / 置顶
 * - 待办行左侧有勾选框，可完成 / 取消完成；完成后置灰 + 删除线并取消置顶
 */
export default function Notebook({
  notes,
  todos,
  countdowns,
  onRect,
  onCreate,
  onCreateTodo,
  onCreateCountdown,
  onHang,
  onTogglePin,
  onReorder,
  onDelete,
  onEdit,
  onEditEnd,
  onHangTodo,
  onTogglePinTodo,
  onToggleDone,
  onReorderTodo,
  onDeleteTodo,
  onEditTodo,
  onHangCountdown,
  onTogglePinCountdown,
  onReorderCountdown,
  onDeleteCountdown,
  onEditCountdown,
  trash,
  onEmptyTrash,
  onRestore,
  onRestoreAll,
  onRemoveTrash,
  z,
  onFocus,
  onClose,
}: {
  notes: Note[];
  todos: Todo[];
  countdowns: Countdown[];
  onRect: (r: Rect | null) => void;
  /** 新增便笺，返回新便笺 id（用于立即选中） */
  onCreate: () => string;
  /** 新增待办，返回新待办 id（用于立即选中） */
  onCreateTodo: () => string;
  /** 新增倒计时，返回新倒计时 id（用于立即选中） */
  onCreateCountdown: () => string;
  onHang: (noteId: string) => void;
  onTogglePin: (noteId: string) => void;
  /** 拖拽排序：把该便笺插到展示顺序的第 index 位 */
  onReorder: (noteId: string, index: number) => void;
  onDelete: (noteId: string) => void;
  /** 右侧直接编辑：实时写回 */
  onEdit: (noteId: string, text: string) => void;
  /** 右侧编辑结束（失焦）：刷新时间 */
  onEditEnd: (noteId: string) => void;
  onHangTodo: (todoId: string) => void;
  onTogglePinTodo: (todoId: string) => void;
  /** 完成 / 取消完成待办 */
  onToggleDone: (todoId: string) => void;
  onReorderTodo: (todoId: string, index: number) => void;
  onDeleteTodo: (todoId: string) => void;
  /** 右侧直接编辑待办：实时写回 */
  onEditTodo: (todoId: string, draft: ReturnType<typeof todoDraftOf>) => void;
  onHangCountdown: (countdownId: string) => void;
  onTogglePinCountdown: (countdownId: string) => void;
  onReorderCountdown: (countdownId: string, index: number) => void;
  onDeleteCountdown: (countdownId: string) => void;
  /** 右侧直接编辑倒计时：实时写回 */
  onEditCountdown: (
    countdownId: string,
    draft: ReturnType<typeof countdownDraftOf>
  ) => void;
  /** 回收站内容（删除的便笺 / 待办 / 倒计时） */
  trash: TrashEntry[];
  /** 清空回收站（Notebook 内已有二次确认） */
  onEmptyTrash: () => void;
  /** 恢复单条：还原到对应列表并移出回收站 */
  onRestore: (id: string) => void;
  /** 还原全部（Notebook 内已有二次确认） */
  onRestoreAll: () => void;
  /** 单条彻底删除：移出回收站 */
  onRemoveTrash: (id: string) => void;
  z?: number;
  onFocus?: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [tab, setTab] = useState<TabKey>("all");
  /** 视图：main = 笔记本首页，trash = 回收站（左右布局保持一致） */
  const [view, setView] = useState<"main" | "trash">("main");
  const [selected, setSelected] = useState<{
    kind: "note" | "todo" | "countdown";
    id: string;
  } | null>(null);
  // 右侧编辑草稿：null = 直接显示便笺原文
  const [draft, setDraft] = useState<string | null>(null);
  // 拖拽排序
  const listRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ id: string } | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropAt, setDropAt] = useState<number | null>(null);
  // 删除角标：垃圾桶按钮右上角的「+N」红点（弹入 → 停留 → 弹出）
  const [badge, setBadge] = useState<{
    n: number;
    seq: number;
    leaving?: boolean;
  } | null>(null);
  const badgeHideT = useRef(0);
  const badgeOutT = useRef(0);

  /** 删除内容时调用：右上角 +N 提示，累计计数，1.4s 无新增后弹出消失 */
  const bumpBadge = () => {
    setBadge((b) => ({ n: (b?.n ?? 0) + 1, seq: (b?.seq ?? 0) + 1 }));
    window.clearTimeout(badgeHideT.current);
    window.clearTimeout(badgeOutT.current);
    badgeHideT.current = window.setTimeout(() => {
      // 先切退场动画，播完再卸载
      setBadge((b) => (b ? { ...b, leaving: true } : b));
      badgeOutT.current = window.setTimeout(() => setBadge(null), 240);
    }, 1400);
  };

  // 卸载清计时器（弹窗关闭时角标不再残留）
  useEffect(
    () => () => {
      window.clearTimeout(badgeHideT.current);
      window.clearTimeout(badgeOutT.current);
    },
    []
  );

  // 便笺：置顶的一组在最前，其余保持（可拖拽调整的）列表顺序
  const orderedNotes = [...notes].sort((a, b) =>
    !!a.pinned !== !!b.pinned ? (a.pinned ? -1 : 1) : 0
  );
  // 待办：置顶且未完成 → 未完成 → 已完成，各组内保持列表顺序
  const orderedTodos = [...todos].sort((a, b) => {
    const g = (t: Todo) => (t.done ? 2 : t.pinned ? 0 : 1);
    return g(a) - g(b);
  });
  // 倒计时：置顶在前，其余保持列表顺序
  const orderedCountdowns = [...countdowns].sort((a, b) =>
    !!a.pinned !== !!b.pinned ? (a.pinned ? -1 : 1) : 0
  );

  // 倒计时行的剩余时间是「现在」的函数：秒级心跳驱动重渲
  const [, setTick] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => setTick((v) => v + 1), 1000);
    return () => window.clearInterval(timer);
  }, []);

  // 当前 Tab 的行
  // - 便笺：置顶组在前，其余保持列表顺序（与原行为一致）
  // - 待办：置顶且未完成 → 未完成 → 已完成（orderedTodos 已排好）
  // - 限时：置顶组在前，其余保持列表顺序
  // - 全部：便笺 / 未完成待办 / 倒计时按创建时间穿插（置顶组在前，新的在前）
  const rows: Row[] =
    tab === "note"
      ? orderedNotes.map((note) => ({ kind: "note", note }) as Row)
      : tab === "todo"
        ? orderedTodos.map((todo) => ({ kind: "todo", todo }) as Row)
        : tab === "countdown"
          ? orderedCountdowns.map((countdown) => ({ kind: "countdown", countdown }) as Row)
          : (() => {
              const mixed: Row[] = [
                ...orderedNotes.map((note) => ({ kind: "note", note }) as Row),
                ...orderedTodos
                  .filter((t) => !t.done)
                  .map((todo) => ({ kind: "todo", todo }) as Row),
                ...orderedCountdowns.map(
                  (countdown) => ({ kind: "countdown", countdown }) as Row
                ),
              ];
              const rowOf = (r: Row): Note | Todo | Countdown =>
                r.kind === "note" ? r.note : r.kind === "todo" ? r.todo : r.countdown;
              const byCreatedDesc = (a: Row, b: Row) =>
                createdOf(rowOf(b)) - createdOf(rowOf(a));
              return [
                ...mixed
                  .filter((r) => !!rowOf(r).pinned)
                  .sort(byCreatedDesc),
                ...mixed
                  .filter((r) => !rowOf(r).pinned)
                  .sort(byCreatedDesc),
              ];
            })();

  const current =
    rows.find(
      (r) =>
        r.kind === selected?.kind &&
        (r.kind === "note"
          ? r.note.id === selected.id
          : r.kind === "todo"
            ? r.todo.id === selected.id
            : r.countdown.id === selected.id)
    ) ?? null;

  // 切换 Tab：丢弃草稿与选中（选中项可能不在新 Tab 里）
  useEffect(() => {
    setDraft(null);
    setSelected(null);
  }, [tab]);

  // 切换视图（首页 ↔ 回收站）：丢弃草稿与选中
  useEffect(() => {
    setDraft(null);
    setSelected(null);
  }, [view]);

  // 切换选中项：丢弃上一份草稿
  useEffect(() => {
    setDraft(null);
  }, [selected]);

  const value = draft ?? (current?.kind === "note" ? current.note.text : "");

  // 是否可拖拽排序：全部 Tab 不排序（跨类型混排）；已完成待办不可排序
  const reorderable = (r: Row) =>
    tab !== "all" && (r.kind === "note" || r.kind === "countdown" || !r.todo.done);

  const onHandleDown = (e: React.PointerEvent, id: string) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    try {
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    } catch {
      /* 指针不可捕获则退化 */
    }
    dragRef.current = { id };
    setDragId(id);
  };

  const onHandleMove = (e: React.PointerEvent) => {
    if (!dragRef.current) return;
    const list = listRef.current;
    if (!list) return;
    const el = document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null;
    const row = el?.closest(".nb-row") as HTMLElement | null;
    if (!row) return;
    const rowsEls = Array.from(list.querySelectorAll<HTMLElement>(".nb-row"));
    const i = rowsEls.indexOf(row);
    if (i < 0) return;
    const r = row.getBoundingClientRect();
    setDropAt(e.clientY > r.top + r.height / 2 ? i + 1 : i);
  };

  const onHandleUp = () => {
    const d = dragRef.current;
    const at = dropAt;
    dragRef.current = null;
    setDragId(null);
    setDropAt(null);
    if (!d || at == null) return;
    if (tab === "todo") onReorderTodo(d.id, at);
    else if (tab === "countdown") onReorderCountdown(d.id, at);
    else onReorder(d.id, at);
  };

  // ---------- 回收站视图（左右布局与首页一致，内容只读） ----------
  const trashRows: Row[] = trash.map((t) =>
    t.kind === "note"
      ? ({ kind: "note", note: t.note } as Row)
      : t.kind === "todo"
        ? ({ kind: "todo", todo: t.todo } as Row)
        : ({ kind: "countdown", countdown: t.countdown } as Row)
  );
  const trashDeletedAt = (id: string): number => {
    const t = trash.find((e) => e.id === id);
    return t ? t.deletedAt : 0;
  };
  const trashCurrent =
    trashRows.find(
      (r) =>
        r.kind === selected?.kind &&
        (r.kind === "note"
          ? r.note.id === selected.id
          : r.kind === "todo"
            ? r.todo.id === selected.id
            : r.countdown.id === selected.id)
    ) ?? null;

  /** 清空回收站：二次确认后交 App 清空 */
  const clearTrash = async () => {
    const ok = await confirm(t("nb.confirmClear"), {
      title: t("nb.clearTrashTitle"),
      kind: "warning",
      okLabel: t("nb.confirmClearOk"),
      cancelLabel: t("nb.cancel"),
    });
    if (ok) onEmptyTrash();
  };

  /** 还原全部：二次确认后交 App 批量还原 */
  const restoreAll = async () => {
    const ok = await confirm(t("nb.confirmRestoreAll"), {
      title: t("nb.restoreAllTitle"),
      kind: "info",
      okLabel: t("nb.confirmRestoreOk"),
      cancelLabel: t("nb.cancel"),
      }
    );
    if (ok) onRestoreAll();
  };

  return (
    <WindowDialog
      id="notebook-dialog"
      title={t("nb.title")}
      width={760}
      onRect={onRect}
      onClose={onClose}
      closeOnOutside
      bodyClassName="nb-body"
      z={z}
      onFocus={onFocus}
      headRight={
        <>
          {view === "main" && (
            <>
              {/* 回收站入口：按钮区最左侧（进入回收站后隐藏，由内容区按钮返回） */}
              <button
                className="wdlg-btn"
                onClick={() => setView("trash")}
                title={t("nb.trash")}
                aria-label={t("nb.trash")}
              >
                <IconTrash />
                {badge && (
                  <span
                    key={badge.seq}
                    className={"nb-trash-badge" + (badge.leaving ? " leaving" : "")}
                  >
                    +{badge.n}
                  </span>
                )}
              </button>
              {/* 便笺按钮：与原来一致（图标 + 「新增便笺」） */}
              <button
                className="wdlg-btn wdlg-wide"
                onClick={() => setSelected({ kind: "note", id: onCreate() })}
                title={t("nb.newNote")}
              >
                <IconNew />
                {t("nb.newNote")}
              </button>
              {/* 待办按钮：同款样式（颜色与「新增便笺」一致，不做绿色语义） */}
              <button
                className="wdlg-btn wdlg-wide"
                onClick={() => setSelected({ kind: "todo", id: onCreateTodo() })}
                title={t("nb.newTodo")}
              >
                <IconTodoNew />
                {t("nb.newTodo")}
              </button>
              {/* 倒计时按钮：同款样式（表盘 icon） */}
              <button
                className="wdlg-btn wdlg-wide"
                onClick={() => setSelected({ kind: "countdown", id: onCreateCountdown() })}
                title={t("nb.newCountdown")}
              >
                <IconCountdownNew />
                {t("nb.newCountdown")}
              </button>
            </>
          )}
        </>
      }
    >
      <div className="nb-inner">
        <div
          className={"nb-list" + (dragId ? " sorting" : "")}
          ref={listRef}
        >
          {view === "trash" ? (
            <>
              {/* 回收站操作行：左侧返回首页，右侧「还原」+「清空」（均有二次确认） */}
              <div className="nb-trash-bar">
                <button
                  className="nb-trash-act"
                  onClick={() => setView("main")}
                  title={t("nb.back")}
                >
                  <IconBack />
                  {t("nb.back")}
                </button>
                <div className="nb-trash-group">
                  <button
                    className="nb-trash-act"
                    onClick={restoreAll}
                    disabled={trash.length === 0}
                    title={t("nb.restoreAllTitle")}
                  >
                    <IconRestore />
                    {t("nb.restore")}
                  </button>
                  <button
                    className="nb-trash-act danger"
                    onClick={clearTrash}
                    disabled={trash.length === 0}
                    title={t("nb.clearTrashTitle")}
                  >
                    <IconEmptyTrash />
                    {t("nb.empty")}
                  </button>
                </div>
              </div>
              {trash.length === 0 && (
                <div className="nb-empty">{t("nb.trashEmpty")}</div>
              )}
              {trashRows.map((r) => {
                const isNote = r.kind === "note";
                const isTodo = r.kind === "todo";
                const id = isNote
                  ? r.note.id
                  : isTodo
                    ? r.todo.id
                    : r.countdown.id;
                return (
                  <div
                    key={id}
                    className={
                      "nb-row" +
                      (trashCurrent &&
                      r.kind === selected?.kind &&
                      id === selected.id
                        ? " on"
                        : "")
                    }
                    onClick={() => setSelected({ kind: r.kind, id })}
                  >
                    <div className="nb-row-main">
                      <div className="nb-row-text">
                        <span
                          className={
                            "nb-kind" +
                            (isNote ? "" : isTodo ? " todo" : " countdown")
                          }
                        >
                          {isNote ? t("nb.kindNote") : isTodo ? t("nb.kindTodo") : t("nb.kindCountdown")}
                        </span>
                        {isNote
                          ? preview(r.note.text)
                          : isTodo
                            ? r.todo.title || t("common.noTitle")
                            : r.countdown.title || t("common.noTitle")}
                      </div>
                      <div className="nb-row-time">
                        {t("nb.deletedAt", { time: stamp(trashDeletedAt(id)) })}
                      </div>
                    </div>
                    <div className="nb-row-ops">
                      <button
                        className="nb-op icon"
                        title={t("nb.restore")}
                        aria-label={t("nb.restore")}
                        onClick={(e) => {
                          e.stopPropagation();
                          onRestore(id);
                        }}
                      >
                        <IconRestore />
                      </button>
                      <button
                        className="nb-op icon danger"
                        title={t("nb.deleteForever")}
                        aria-label={t("nb.deleteForever")}
                        onClick={(e) => {
                          e.stopPropagation();
                          onRemoveTrash(id);
                        }}
                      >
                        <IconTrash />
                      </button>
                    </div>
                  </div>
                );
              })}
            </>
          ) : (
            <>
              <div className="nb-tabs">
                {TABS.map((tb) => (
                  <button
                    key={tb.key}
                    className={"nb-tab" + (tb.key === tab ? " on" : "")}
                    onClick={() => setTab(tb.key)}
                  >
                    {t(tb.labelKey)}
                  </button>
                ))}
              </div>
              {rows.length === 0 && (
                <div className="nb-empty">
                  {tab === "todo"
                    ? t("nb.emptyTodo")
                    : tab === "countdown"
                      ? t("nb.emptyCountdown")
                      : t("nb.emptyNote")}
                </div>
              )}
              {rows.map((r, i) => {
            const isNote = r.kind === "note";
            const isTodo = r.kind === "todo";
            const isCountdown = r.kind === "countdown";
            const id = isNote
              ? r.note.id
              : isTodo
                ? r.todo.id
                : r.countdown.id;
            const pinned = isNote
              ? !!r.note.pinned
              : isTodo
                ? !!r.todo.pinned
                : !!r.countdown.pinned;
            const done = isTodo && r.todo.done;
            const canDrag = reorderable(r);
            return (
              <div
                key={id}
                data-id={id}
                className={
                  "nb-row" +
                  (current && r.kind === selected?.kind && id === selected.id ? " on" : "") +
                  (id === dragId ? " dragging" : "") +
                  (done ? " done" : "") +
                  (dropAt === i ? " drop-top" : "") +
                  (dropAt === i + 1 && i === rows.length - 1 ? " drop-bottom" : "")
                }
                onClick={() =>
                  setSelected({ kind: r.kind, id })
                }
              >
                {canDrag && (
                  <span
                    className="nb-grip"
                    title={t("nb.dragToReorder")}
                    onPointerDown={(e) => onHandleDown(e, id)}
                    onPointerMove={onHandleMove}
                    onPointerUp={onHandleUp}
                    onPointerCancel={onHandleUp}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <IconDrag />
                  </span>
                )}
                {!isNote && isTodo && (
                  <button
                    className={"nb-check" + (done ? " on" : "")}
                    title={done ? t("nb.undone") : t("nb.done")}
                    aria-label={done ? t("nb.undone") : t("nb.done")}
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleDone(id);
                    }}
                  >
                    <IconCheck />
                  </button>
                )}
                <div className="nb-row-main">
                  <div className="nb-row-text">
                    {tab === "all" && (
                      <span
                        className={
                          "nb-kind" +
                          (isNote ? "" : isTodo ? " todo" : " countdown")
                        }
                      >
                        {isNote ? t("nb.kindNote") : isTodo ? t("nb.kindTodo") : t("nb.kindCountdown")}
                      </span>
                    )}
                    {pinned && <span className="nb-pin-mark">{t("nb.pin")}</span>}
                    {isNote
                      ? preview(r.note.text)
                      : isTodo
                        ? r.todo.title || t("common.noTitle")
                        : r.countdown.title || t("common.noTitle")}
                  </div>
                  <div className="nb-row-time">
                    {isNote
                      ? stamp(r.note.updatedAt)
                      : isTodo
                        ? todoStamp(r.todo)
                        : countdownStamp(r.countdown)}
                  </div>
                </div>
                <div className="nb-row-ops">
                  {!done && (
                    <button
                      className={"nb-op icon" + (pinned ? " active" : "")}
                      title={pinned ? t("nb.unpin") : t("nb.pin")}
                      aria-label={pinned ? t("nb.unpin") : t("nb.pin")}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (isNote) onTogglePin(id);
                        else if (isTodo) onTogglePinTodo(id);
                        else onTogglePinCountdown(id);
                      }}
                    >
                      <IconPin />
                    </button>
                  )}
                  {!done && (
                    <button
                      className="nb-op icon"
                      title={t("nb.hang")}
                      aria-label={t("nb.hang")}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (isNote) onHang(id);
                        else if (isTodo) onHangTodo(id);
                        else onHangCountdown(id);
                      }}
                    >
                      <IconHang />
                    </button>
                  )}
                  <button
                    className="nb-op icon danger"
                    title={t("nb.delete")}
                    aria-label={t("nb.delete")}
                    onClick={(e) => {
                      e.stopPropagation();
                      bumpBadge();
                      if (isNote) onDelete(id);
                      else if (isTodo) onDeleteTodo(id);
                      else onDeleteCountdown(id);
                    }}
                  >
                    <IconTrash />
                  </button>
                </div>
              </div>
            );
          })}
            </>
          )}
        </div>
        <div className="nb-content">
          {view === "trash" ? (
            trashCurrent ? (
              /* 回收站：内容只读展示（标题 / 正文 / 删除信息） */
              <div className="nb-readonly">
                <div className="nb-ro-title">
                  {trashCurrent.kind === "note"
                    ? t("nb.kindNote")
                    : trashCurrent.kind === "todo"
                      ? trashCurrent.todo.title || t("common.noTitle")
                      : trashCurrent.countdown.title || t("common.noTitle")}
                </div>
                <div className="nb-ro-meta">
                  {t("nb.deletedAt", { time: stamp(trashDeletedAt(
                    trashCurrent.kind === "note"
                      ? trashCurrent.note.id
                      : trashCurrent.kind === "todo"
                        ? trashCurrent.todo.id
                        : trashCurrent.countdown.id
                  )) })}
                  {trashCurrent.kind === "todo" && trashCurrent.todo.done
                    ? ` · ${t("nb.completed")}`
                    : ""}
                </div>
                <div className="nb-ro-body">
                  {(() => {
                    const body =
                      trashCurrent.kind === "note"
                        ? trashCurrent.note.text
                        : trashCurrent.kind === "todo"
                          ? trashCurrent.todo.text
                          : trashCurrent.countdown.text;
                    return body ? <RichText text={body} /> : t("common.noContent");
                  })()}
                </div>
              </div>
            ) : (
              <div className="nb-placeholder">
                <div className="nb-ph-text">
                  {trash.length === 0
                    ? t("nb.trashEmpty")
                    : t("nb.selectTrash")}
                </div>
              </div>
            )
          ) : current ? (
            current.kind === "todo" ? (
              <div className="nb-todo-edit">
                <TodoFields
                  value={todoDraftOf(current.todo)}
                  onChange={(d) => onEditTodo(current.todo.id, d)}
                />
              </div>
            ) : current.kind === "countdown" ? (
              <div className="nb-todo-edit">
                <CountdownFields
                  value={countdownDraftOf(current.countdown)}
                  onChange={(d) => onEditCountdown(current.countdown.id, d)}
                />
              </div>
            ) : (
              <ImageEditor
                key={current.note.id}
                className="nb-text nb-edit"
                value={value}
                placeholder={t("nb.ph")}
                onChange={(v) => {
                  setDraft(v);
                  onEdit(current.note.id, v);
                }}
                onBlur={() => onEditEnd(current.note.id)}
                onKeyDown={(e) => e.stopPropagation()}
              />
            )
          ) : (
            <div className="nb-placeholder">
              <div className="nb-ph-text">
                {tab === "todo"
                  ? t("nb.selectTodo")
                  : tab === "countdown"
                    ? t("nb.selectCountdown")
                    : t("nb.selectNote")}
              </div>
            </div>
          )}
        </div>
      </div>
    </WindowDialog>
  );
}
