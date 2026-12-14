import { invoke } from "@tauri-apps/api/core";

export interface ThumbInfo {
  kind: "image" | "folder" | "file";
  w: number;
  h: number;
  b64: string;
  icon: string;
  error?: string;
}

/** 持久化卡片：文件卡片带 path，便笺卡片只带 noteId，待办卡片只带 todoId，倒计时卡片只带 countdownId */
export type SavedItem =
  | { path: string; source: "drag" | "clip" }
  | { noteId: string }
  | { todoId: string }
  | { countdownId: string };

/** 另存为时落地的便笺 txt */
export interface NoteFile {
  name: string; // 不含扩展名
  text: string;
}

interface SavedNote {
  id: string;
  text: string;
  updatedAt: number;
  createdAt?: number;
  pinned?: boolean;
}

export interface SavedTodo {
  id: string;
  title: string;
  text: string;
  startAt: number;
  endAt: number;
  repeat: boolean;
  remindStart: number | null;
  remindEnd: number | null;
  done: boolean;
  updatedAt: number;
  createdAt?: number;
  pinned?: boolean;
}

export interface SavedCountdown {
  id: string;
  title: string;
  text: string;
  endAt: number;
  updatedAt: number;
  createdAt?: number;
  pinned?: boolean;
}

export const api = {
  getState: () =>
    invoke<{
      items: SavedItem[];
      size: string | null;
      hideEntryCards?: boolean;
      lang?: string | null;
      notes?: SavedNote[];
      todos?: SavedTodo[];
      countdowns?: SavedCountdown[];
    }>("get_state"),
  saveState: (
    items: SavedItem[],
    notes: SavedNote[],
    todos: SavedTodo[],
    countdowns: SavedCountdown[],
    hideEntryCards: boolean
  ) =>
    invoke<void>("save_state", {
      items,
      notes,
      todos,
      countdowns,
      hideEntryCards,
    }),
  openPath: (path: string) => invoke<void>("open_path", { path }),
  /** 正文内联图片：在独立大窗口中查看 / 标注（w / h 为图片原始尺寸，用于适配窗口大小；token 用于回填编辑结果） */
  openImageViewer: (dataUrl: string, w: number, h: number, title: string, token: string) =>
    invoke<void>("open_image_viewer", { dataUrl, w, h, title, token }),
  /** 图片卡片「编辑」：读原图为 data URL（全分辨率） */
  readImageDataUrl: (path: string) => invoke<string>("read_image_data_url", { path }),
  /** 图片卡片「编辑」完成：合成结果落到 inbox（不覆盖原文件），返回新路径 */
  saveEditedImage: (dataUrl: string, name: string) =>
    invoke<string>("save_edited_image", { dataUrl, name }),
  /** 把 data URL（base64）解码写到 path（查看 / 编辑窗口「下载」） */
  writeDataUrl: (path: string, dataUrl: string) =>
    invoke<void>("write_data_url", { path, dataUrl }),
  /** 单张另存为：复制文件到 dst */
  copyFile: (src: string, dst: string) => invoke<void>("copy_file", { src, dst }),
  viewerImage: () => invoke<{ src: string; token: string } | null>("viewer_image"),
  showInFolder: (path: string) => invoke<void>("show_in_folder", { path }),
  saveToFolder: (paths: string[], folder: string, notes: NoteFile[]) =>
    invoke<string>("save_to_folder", { paths, folder, notes }),
  copyToClipboard: (path: string) => invoke<void>("copy_to_clipboard", { path }),
  /** 便笺：把正文作为纯文本写进剪贴板 */
  copyText: (text: string) => invoke<void>("copy_text_to_clipboard", { text }),
  /** 便笺：把正文作为纯文本拖出（Windows；macOS 走 drag 插件的 Data 拖放） */
  dragText: (text: string) => invoke<void>("drag_text", { text }),
  setHitRects: (
    rects: [number, number, number, number][],
    panelH: number,
    scrollable: boolean
  ) => invoke<void>("set_hit_rects", { rects, panelH, scrollable }),
  showRope: () => invoke<void>("show_rope"),
  /** 收起动画开始：立刻整条转穿透（不等动画结束才隐藏窗口） */
  collapseRope: () => invoke<void>("collapse_rope"),
  hideRope: () => invoke<void>("hide_rope"),
  /** 待办提醒展示期间绳子收起：保持窗口显示（提醒继续展示），仅复位触发状态 */
  collapseRopeKeepWindow: () => invoke<void>("collapse_rope_keep_window"),
  /** 待办提醒：只显示窗口（不唤出绳子），仅展示提醒消息本身 */
  showReminderWindow: () => invoke<void>("show_reminder_window"),
  activateApp: () => invoke<void>("activate_app"),
  makeThumb: (path: string, maxPx: number) =>
    invoke<ThumbInfo>("make_thumb", { path, maxPx }),
  requestMacPermission: () => invoke<boolean>("request_mac_permission"),
  /** 触发区域（屏幕宽度比例区间 [start, end]，0~1） */
  getTriggerRange: () => invoke<[number, number]>("get_trigger_range"),
  setTriggerRange: (start: number, end: number) =>
    invoke<void>("set_trigger_range", { start, end }),
  closeTriggerPicker: () => invoke<void>("close_trigger_picker"),
  // ---------- 相机卡片：区域截图 ----------
  /** 撤掉条带窗口 → 抓光标所在显示器 → 打开框选窗口 */
  startScreenshot: () => invoke<void>("start_screenshot"),
  /** 框选窗口取冻结帧（预览 JPEG 字节；编码失败时为 BMP） */
  screenshotImage: () => invoke<ArrayBuffer>("screenshot_image"),
  /** 确认框选（冻结帧原始像素坐标）：裁剪、叠加标注层（透明底 PNG 的 base64）存 PNG 并挂上绳子 */
  screenshotConfirm: (x: number, y: number, w: number, h: number, annot?: string) =>
    invoke<void>("screenshot_confirm", { x, y, w, h, annot }),
  /** 下载：裁剪 + 标注合成为 PNG 写到 path，随后结束截图 */
  screenshotSave: (x: number, y: number, w: number, h: number, path: string, annot?: string) =>
    invoke<void>("screenshot_save", { x, y, w, h, annot, path }),
  screenshotCancel: () => invoke<void>("screenshot_cancel"),
  /** 显示截图窗口（macOS 先以全透明显示，见 screenshotReveal） */
  screenshotShow: () => invoke<void>("screenshot_show"),
  /** 新帧画好后恢复不透明（macOS；其它平台空操作） */
  screenshotReveal: () => invoke<void>("screenshot_reveal"),
};
