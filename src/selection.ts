// 绳上卡片多选（Ctrl / ⌘ + 单击切换）的全局状态。
//
// 各类卡片组件（普通 / 便笺 / 待办 / 倒计时）都要读写选中状态，且拖出时要拿到
// 其余被选卡片的数据；用模块级 store + useSyncExternalStore，免得层层透传 props。
// 卡片列表与卡片文字由 App 注册（registerSource），保证拿到的是最新数据、绳上顺序。
import { useSyncExternalStore } from "react";
import { startDrag } from "@crabnebula/tauri-plugin-drag";
import i18next from "i18next";
import { api } from "./api";
import { stripImages } from "./inlineImages";
import type { Item } from "./types";

const IS_MAC = typeof navigator !== "undefined" && /mac/i.test(navigator.userAgent || "");

let sel: ReadonlySet<string> = new Set();
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());
const subscribe = (f: () => void) => {
  subs.add(f);
  return () => {
    subs.delete(f);
  };
};

export const getSelection = () => sel;

export function setSelection(ids: Iterable<string>) {
  sel = new Set(ids);
  emit();
}

export function clearSelection() {
  if (!sel.size) return;
  sel = new Set();
  emit();
}

export function toggleSelected(id: string) {
  const next = new Set(sel);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  sel = next;
  emit();
}

/** 当前卡片是否被选中（订阅变化） */
export function useIsSelected(id: string) {
  return useSyncExternalStore(subscribe, () => sel.has(id));
}

/** 多选修饰键：Windows Ctrl / macOS ⌘（两者都认） */
export const isMultiSelectKey = (e: { ctrlKey: boolean; metaKey: boolean }) => e.ctrlKey || e.metaKey;

/**
 * 卡片的普通单击（无修饰键）：有多选时先清空。
 * 返回 true 表示本次是 Ctrl / ⌘ 单击，已切换选中，调用方不再执行单击默认行为
 */
export function handleSelectClick(e: { ctrlKey: boolean; metaKey: boolean }, id: string): boolean {
  if (isMultiSelectKey(e)) {
    toggleSelected(id);
    return true;
  }
  clearSelection();
  return false;
}

// ---------- App 注册的数据源 ----------
let getItems: () => Item[] = () => [];
let getText: (item: Item) => string = (it) => it.text ?? "";

export function registerSource(items: () => Item[], text: (item: Item) => string) {
  getItems = items;
  getText = text;
}

/** 卡片对应的文字内容（便笺正文 / 待办、倒计时的标题 + 内容） */
export const itemText = (item: Item) => getText(item);

/**
 * 以 item 为操作对象时的多选分组：item 处于选中状态且选中 ≥ 2 张时，
 * 返回全部被选卡片（绳上顺序）；否则 null（按单张处理）
 */
export function selectedGroup(item: Item): Item[] | null {
  if (!sel.has(item.id) || sel.size < 2) return null;
  const group = getItems().filter((it) => sel.has(it.id));
  return group.length > 1 ? group : null;
}

const isFileItem = (it: Item) => it.kind === "image" || it.kind === "folder" || it.kind === "file";

/**
 * 多张卡片一起拖出：含文件类卡片时以文件形式拖出（文字类卡片无法与文件混拖，略过）；
 * 全是便笺 / 待办 / 倒计时时，各自文字以空行拼接后作为文字拖出
 */
export function dragGroup(group: Item[]): Promise<unknown> {
  const files = group.filter(isFileItem);
  if (files.length) {
    return startDrag({
      item: files.map((it) => it.path),
      icon: files.find((it) => it.thumb?.icon)?.thumb?.icon ?? "",
    });
  }
  const text = group
    .map(itemText)
    .map((s) => s.trim())
    .filter(Boolean)
    .join("\n\n");
  if (!text) return Promise.resolve();
  if (IS_MAC) {
    const icon = textDragImage(text, group.length);
    // 画不出拖影就退化为「复制」，至少内容能带走
    if (!icon) return api.copyText(text);
    return startDrag({ item: { data: text, types: ["public.utf8-plain-text"] }, icon });
  }
  return api.dragText(text);
}

// macOS 文字拖出必须带一张图：画成便签纸，右上角标注张数
function textDragImage(text: string, count: number): string {
  try {
    const c = document.createElement("canvas");
    c.width = 240;
    c.height = 150;
    const g = c.getContext("2d");
    if (!g) return "";
    g.fillStyle = "#ffee9e";
    g.fillRect(0, 0, c.width, c.height);
    g.fillStyle = "#4a3f12";
    g.font = "14px -apple-system, 'Segoe UI', sans-serif";
    const plain = stripImages(text, `[${i18next.t("ed.image")}]`);
    const flat: string[] = [];
    for (const line of plain.split(/\r?\n/)) {
      for (let i = 0; i < line.length; i += 14) flat.push(line.slice(i, i + 14));
      if (flat.length > 6) break;
    }
    flat.slice(0, 6).forEach((l, i) => g.fillText(l, 12, 26 + i * 20));
    g.fillStyle = "#5682f5";
    g.beginPath();
    g.arc(c.width - 20, 20, 13, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = "#fff";
    g.font = "bold 13px -apple-system, 'Segoe UI', sans-serif";
    g.textAlign = "center";
    g.fillText(String(count), c.width - 20, 25);
    const url = c.toDataURL("image/png");
    return url.startsWith("data:image/png;base64,") ? url : "";
  } catch {
    return "";
  }
}
