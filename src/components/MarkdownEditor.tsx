import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { listen } from "@tauri-apps/api/event";
import {
  Editor,
  type DefaultValue,
  defaultValueCtx,
  editorViewCtx,
  editorViewOptionsCtx,
  rootCtx,
  serializerCtx,
} from "@milkdown/kit/core";
import {
  commonmark,
  createCodeBlockCommand,
  imageSchema,
  insertHrCommand,
  liftListItemCommand,
  toggleEmphasisCommand,
  toggleInlineCodeCommand,
  toggleStrongCommand,
  turnIntoTextCommand,
  wrapInBlockquoteCommand,
  wrapInBulletListCommand,
  wrapInHeadingCommand,
  wrapInOrderedListCommand,
} from "@milkdown/kit/preset/commonmark";
import { gfm, insertTableCommand, toggleStrikethroughCommand, toggleTaskListCommand } from "@milkdown/kit/preset/gfm";
import { history, redoCommand, undoCommand } from "@milkdown/kit/plugin/history";
import { clipboard } from "@milkdown/kit/plugin/clipboard";
import { $prose, $view, callCommand, replaceAll } from "@milkdown/kit/utils";
import { lift } from "@milkdown/kit/prose/commands";
import { NodeSelection, Plugin, PluginKey, Selection, TextSelection, type EditorState } from "@milkdown/kit/prose/state";
import { Fragment, Node as PMNodeClass, Slice, type Node as PMNode, type Schema } from "@milkdown/kit/prose/model";
import type { EditorView } from "@milkdown/kit/prose/view";
import { api } from "../api";
import ContextMenu, { MenuState } from "./ContextMenu";
import { altWithSize, applyImageSize, imageFileToDataUrl, parseAlt } from "../inlineImages";
import "@milkdown/kit/prose/view/style/prosemirror.css";
import MdToolbar, { type MdAction, type MdActive } from "./MdToolbar";

/**
 * 正文编辑器：Markdown 所见即所得（Milkdown / ProseMirror，类 Typora「视图即编辑」）。
 * - value / onChange 是 Markdown 正文；旧的纯文本正文原样兼容（单个换行保留为换行）；
 * - 输入 `# `、`- `、`> `、``` 、`**粗体**` 等即时渲染成对应格式；
 * - 粘贴 / 拖入图片：压缩后以 `![图片](data URL)` 内嵌；
 * - 单击图片选中（拖锚点调整显示尺寸，Delete 删除），双击在查看窗口标注，右键查看 / 删除；
 * - 非受控：只在挂载 / 外部改了 value 时按 value 重建文档。
 */

type Handle = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";
const HANDLES: Handle[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];
/** 拖拽调整图片显示尺寸的最小边长 */
const MIN_IMG = 24;

/** 只允许内嵌图片与网络图片（防 javascript: 等） */
const safeSrc = (src: string) => (/^(data:image\/|https?:|blob:)/i.test(src) ? src : "");

/** 序列化结果规整：去掉末尾换行，空文档记为空串 */
const tidy = (md: string) => {
  const v = md.replace(/\s+$/, "");
  return v === "<br />" ? "" : v;
};

/** 纯文本文档（Markdown 解析失败时兜底）：每行一个段落，内容原样保留 */
function plainDocJSON(text: string) {
  return {
    type: "doc",
    content: (text || "").split(/\r?\n/).map((line) =>
      line ? { type: "paragraph", content: [{ type: "text", text: line }] } : { type: "paragraph", content: [] },
    ),
  };
}

/** 用纯文本整体替换文档 */
function setPlainText(view: EditorView, text: string) {
  const doc = PMNodeClass.fromJSON(view.state.schema, plainDocJSON(text));
  view.dispatch(view.state.tr.replaceWith(0, view.state.doc.content.size, doc.content));
}

/** 文档是否为空（只有一个空段落） */
const isDocEmpty = (doc: PMNode) =>
  doc.childCount === 0 ||
  (doc.childCount === 1 && !!doc.firstChild?.isTextblock && doc.firstChild.content.size === 0);

/** fixed 定位的坐标原点：宿主带 transform / filter / backdrop-filter 时会成为 fixed 的包含块 */
function fixedOrigin(host: HTMLElement): { x: number; y: number } {
  if (host === document.body) return { x: 0, y: 0 };
  const cs = getComputedStyle(host);
  const contains =
    cs.transform !== "none" ||
    cs.filter !== "none" ||
    (cs.backdropFilter && cs.backdropFilter !== "none") ||
    cs.perspective !== "none" ||
    /transform|filter/.test(cs.willChange) ||
    /paint|layout|strict|content/.test(cs.contain);
  if (!contains) return { x: 0, y: 0 };
  const r = host.getBoundingClientRect();
  return { x: r.left + host.clientLeft, y: r.top + host.clientTop };
}

/** 剪贴板 / 拖放里的图片文件 */
function imageFiles(dt: DataTransfer | null): File[] {
  if (!dt) return [];
  const files = Array.from(dt.files).filter((f) => f.type.startsWith("image/"));
  if (files.length > 0) return files;
  // 兜底：部分 WebKit（macOS）版本粘贴图片时 files 为空，只在 items 里给出
  return Array.from(dt.items ?? [])
    .filter((it) => it.kind === "file" && it.type.startsWith("image/"))
    .map((it) => it.getAsFile())
    .filter((f): f is File => !!f);
}

/** 光标 / 选区处已生效的格式（工具栏高亮用） */
function activeOf(state: EditorState): MdActive {
  const { from, to, empty, $from } = state.selection;
  const marks = state.schema.marks;
  const hasMark = (name: string) => {
    const type = marks[name];
    if (!type) return false;
    if (empty) return !!type.isInSet(state.storedMarks ?? $from.marks());
    return state.doc.rangeHasMark(from, to, type);
  };
  const a: MdActive = {
    bold: hasMark("strong"),
    italic: hasMark("emphasis"),
    strike: hasMark("strike_through"),
    code: hasMark("inlineCode"),
  };
  const parent = $from.parent;
  if (parent.type.name === "heading") {
    const l = Number(parent.attrs.level);
    if (l === 1) a.h1 = true;
    else if (l === 2) a.h2 = true;
    else if (l === 3) a.h3 = true;
  }
  if (parent.type.name === "code_block") a.codeBlock = true;
  // 最近一层列表决定列表类型；任务列表 = 列表项带 checked
  let listDone = false;
  for (let d = $from.depth; d > 0; d--) {
    const n = $from.node(d);
    const name = n.type.name;
    if (name === "blockquote") a.quote = true;
    if (listDone) continue;
    if (name === "list_item" && n.attrs.checked != null) {
      a.task = true;
      listDone = true;
    } else if (name === "bullet_list") {
      a.bullet = true;
      listDone = true;
    } else if (name === "ordered_list") {
      a.ordered = true;
      listDone = true;
    }
  }
  return a;
}

/** 把光标所在的最近一层列表换成另一种列表（无序 <-> 有序），保持内容不动 */
function convertList(view: EditorView, to: "bullet_list" | "ordered_list"): boolean {
  const { $from } = view.state.selection;
  for (let d = $from.depth; d > 0; d--) {
    const n = $from.node(d);
    if (n.type.name === "bullet_list" || n.type.name === "ordered_list") {
      const type = view.state.schema.nodes[to];
      if (!type) return false;
      view.dispatch(view.state.tr.setNodeMarkup($from.before(d), type));
      return true;
    }
  }
  return false;
}

/** 图片节点视图：按说明里的尺寸后缀设置显示大小，选中时描边 */
const imageView = $view(imageSchema.node, () => (initial) => {
  let node = initial;
  const img = document.createElement("img");
  img.className = "rt-img";
  img.draggable = false;
  const apply = (n: PMNode) => {
    const src = safeSrc(String(n.attrs.src ?? ""));
    if (img.getAttribute("src") !== src) img.src = src;
    const { alt, ...size } = parseAlt(String(n.attrs.alt ?? ""));
    img.alt = alt;
    applyImageSize(img, size);
  };
  apply(node);
  return {
    dom: img,
    update: (n) => {
      if (n.type !== node.type) return false;
      node = n;
      apply(n);
      return true;
    },
    selectNode: () => img.classList.add("is-selected"),
    deselectNode: () => img.classList.remove("is-selected"),
    ignoreMutation: () => true,
  };
});

const MarkdownEditor = forwardRef<
  HTMLDivElement | null,
  {
    value: string;
    onChange: (v: string) => void;
    className?: string;
    placeholder?: string;
    autoFocus?: boolean;
    onKeyDown?: (e: React.KeyboardEvent<HTMLDivElement>) => void;
    onBlur?: () => void;
  }
>(function MarkdownEditor({ value, onChange, className, placeholder, autoFocus, onKeyDown, onBlur }, ref) {
  const { t } = useTranslation();
  const elRef = useRef<HTMLDivElement>(null);
  /** Milkdown 挂载点（工具栏之下） */
  const bodyRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const editorRef = useRef<Editor | null>(null);
  /** 最近一次与外部同步的正文（自己 onChange 回来的值不重建文档，免得光标跳走） */
  const lastRef = useRef<string>(value);
  /** 外部替换文档期间不回传 onChange（规整化差异不算用户编辑） */
  const silentRef = useRef(false);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const latestValueRef = useRef(value);
  latestValueRef.current = value;
  const [empty, setEmpty] = useState(!value);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [selImg, setSelImg] = useState<{ img: HTMLImageElement; pos: number } | null>(null);
  const [active, setActive] = useState<MdActive>({});
  const activeRef = useRef<MdActive>({});
  useImperativeHandle(ref, () => elRef.current as HTMLDivElement);

  /** 整篇替换为 md（外部同步，不回传 onChange）；解析失败按纯文本 */
  const replaceDoc = (ed: Editor, view: EditorView, md: string) => {
    silentRef.current = true;
    try {
      ed.action(replaceAll(md));
    } catch (err) {
      console.error("[MarkdownEditor] 正文解析失败，按纯文本显示：", err);
      setPlainText(view, md);
    } finally {
      silentRef.current = false;
    }
  };

  // ---------- 创建 / 销毁编辑器 ----------
  useEffect(() => {
    const root = bodyRef.current;
    if (!root) return;
    let disposed = false;
    const label = t("ed.image");

    const insertImages = (view: EditorView, files: File[], at?: number) => {
      Promise.all(files.map((f) => imageFileToDataUrl(f)))
        .then((urls) => {
          if (disposed || viewRef.current !== view) return;
          const schema: Schema = view.state.schema;
          const nodes = urls.map((src) => schema.nodes.image.create({ src, alt: label }));
          const tr = view.state.tr;
          if (at != null) tr.insert(Math.min(at, tr.doc.content.size), Fragment.from(nodes));
          else tr.replaceSelection(new Slice(Fragment.from(nodes), 0, 0));
          view.dispatch(tr.scrollIntoView());
          view.focus();
        })
        .catch(console.error);
    };

    // 同步回传正文 + 跟踪选中图片（Milkdown 自带 listener 有防抖，Ctrl+Enter 保存会丢最后几个字）
    const syncPlugin = $prose(
      (ctx) =>
        new Plugin({
          key: new PluginKey("rt-sync"),
          view: () => ({
            update: (view, prev) => {
              const { state } = view;
              const sel = state.selection;
              if (sel instanceof NodeSelection && sel.node.type.name === "image") {
                const dom = view.nodeDOM(sel.from);
                setSelImg(dom instanceof HTMLImageElement ? { img: dom, pos: sel.from } : null);
              } else setSelImg(null);
              // 工具栏高亮：只在状态确实变化时更新，避免每次按键都重渲
              const act = activeOf(state);
              const old = activeRef.current;
              const keys = [...new Set([...Object.keys(act), ...Object.keys(old)])] as MdAction[];
              if (keys.some((k) => !!act[k] !== !!old[k])) {
                activeRef.current = act;
                setActive(act);
              }
              if (state.doc.eq(prev.doc)) return;
              setEmpty(isDocEmpty(state.doc));
              if (silentRef.current) return;
              const md = tidy(ctx.get(serializerCtx)(state.doc));
              lastRef.current = md;
              onChangeRef.current(md);
            },
          }),
        }),
    );

    const build = (initial: DefaultValue) =>
      Editor.make()
      .config((ctx) => {
        ctx.set(rootCtx, root);
        ctx.set(defaultValueCtx, initial);
        ctx.update(editorViewOptionsCtx, (prev) => ({
          ...prev,
          attributes: { class: "rt-pm", spellcheck: "false" },
          // 图片粘贴 / 拖入：压缩成 data URL 内嵌（先于 Milkdown 剪贴板插件处理）
          handlePaste: (view, event) => {
            const files = imageFiles(event.clipboardData);
            if (!files.length) return false;
            event.preventDefault();
            insertImages(view, files);
            return true;
          },
          handleDrop: (view, event) => {
            const files = imageFiles(event.dataTransfer);
            if (!files.length) return false;
            event.preventDefault();
            const pos = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos;
            insertImages(view, files, pos);
            return true;
          },
          handleDOMEvents: {
            // 正文里的链接不在应用窗口内跳转
            click: (_view, event) => {
              if ((event.target as HTMLElement | null)?.closest?.("a")) event.preventDefault();
              return false;
            },
          },
        }));
      })
      .use(commonmark)
      .use(gfm)
      .use(history)
      .use(clipboard)
      .use(imageView)
      .use(syncPlugin);

    const onReady = (ed: Editor) => {
      if (disposed) {
        void ed.destroy();
        return;
      }
      editorRef.current = ed;
      const v = ed.ctx.get(editorViewCtx);
      viewRef.current = v;
      setEmpty(isDocEmpty(v.state.doc));
      // 挂载期间外部 value 已变：补一次同步
      if (lastRef.current !== latestValueRef.current) {
        lastRef.current = latestValueRef.current;
        replaceDoc(ed, v, latestValueRef.current);
      }
      if (autoFocus) {
        // 光标落到末尾（编辑已有内容时方便续写）
        v.dispatch(v.state.tr.setSelection(Selection.atEnd(v.state.doc)).scrollIntoView());
        v.focus();
      }
    };
    // 正文按 Markdown 解析失败时不能让内容「消失」：记录错误，按纯文本重建编辑器
    build(lastRef.current)
      .create()
      .then(onReady)
      .catch((err) => {
        console.error("[MarkdownEditor] 正文解析失败，按纯文本显示：", err);
        if (disposed) return;
        return build({ type: "json", value: plainDocJSON(lastRef.current) })
          .create()
          .then(onReady);
      })
      .catch((err) => console.error("[MarkdownEditor] 编辑器创建失败：", err));
    return () => {
      disposed = true;
      viewRef.current = null;
      const ed = editorRef.current;
      editorRef.current = null;
      if (ed) void ed.destroy();
    };
    // 只在挂载时创建；value 变化由下方 effect 同步
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---------- 工具栏 ----------
  const onToolbar = (a: MdAction) => {
    const ed = editorRef.current;
    const view = viewRef.current;
    if (!ed || !view) return;
    const act = activeRef.current;
    switch (a) {
      case "undo":
        ed.action(callCommand(undoCommand.key));
        break;
      case "redo":
        ed.action(callCommand(redoCommand.key));
        break;
      case "h1":
      case "h2":
      case "h3":
        // 已是该级标题：还原为正文
        ed.action(
          act[a] ? callCommand(turnIntoTextCommand.key) : callCommand(wrapInHeadingCommand.key, Number(a[1])),
        );
        break;
      case "bold":
        ed.action(callCommand(toggleStrongCommand.key));
        break;
      case "italic":
        ed.action(callCommand(toggleEmphasisCommand.key));
        break;
      case "strike":
        ed.action(callCommand(toggleStrikethroughCommand.key));
        break;
      case "code":
        ed.action(callCommand(toggleInlineCodeCommand.key));
        break;
      case "bullet":
      case "ordered":
        if (act[a]) ed.action(callCommand(liftListItemCommand.key)); // 再点一次：移出列表
        else if (!((act.bullet || act.ordered) && convertList(view, a === "bullet" ? "bullet_list" : "ordered_list")))
          ed.action(callCommand(a === "bullet" ? wrapInBulletListCommand.key : wrapInOrderedListCommand.key));
        break;
      case "task":
        ed.action(callCommand(toggleTaskListCommand.key));
        break;
      case "quote":
        if (act.quote) lift(view.state, view.dispatch);
        else ed.action(callCommand(wrapInBlockquoteCommand.key));
        break;
      case "codeBlock":
        ed.action(act.codeBlock ? callCommand(turnIntoTextCommand.key) : callCommand(createCodeBlockCommand.key));
        break;
      case "hr":
      case "table": {
        // 插在当前段落之后：不替换选中的文字，也不把段落从光标处劈开
        const { $to } = view.state.selection;
        if ($to.parent.isTextblock && $to.parent.content.size > 0) {
          const after = $to.after($to.depth);
          const tr = view.state.tr.insert(after, view.state.schema.nodes.paragraph.create());
          view.dispatch(tr.setSelection(TextSelection.create(tr.doc, after + 1)));
        }
        ed.action(
          a === "hr"
            ? callCommand(insertHrCommand.key)
            : callCommand(insertTableCommand.key, { row: 3, col: 3 }),
        );
        break;
      }
    }
    view.focus();
  };

  // 工具栏吸顶并铺满编辑框宽度：按编辑框自身内边距抵消（各处编辑框内边距不同）
  useLayoutEffect(() => {
    const el = elRef.current;
    if (!el) return;
    const cs = getComputedStyle(el);
    el.style.setProperty("--rt-pt", cs.paddingTop);
    el.style.setProperty("--rt-pl", cs.paddingLeft);
    el.style.setProperty("--rt-pr", cs.paddingRight);
  }, [className]);

  // ---------- 外部修改 value：替换整篇文档 ----------
  useEffect(() => {
    const ed = editorRef.current;
    if (!ed || value === lastRef.current) return;
    lastRef.current = value;
    const view = viewRef.current;
    if (view) replaceDoc(ed, view, value);
  }, [value]);

  // ---------- 选中图片的拖拽锚点（四角等比缩放，四边单向拉伸） ----------
  const [box, setBox] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [resizing, setResizing] = useState(false);
  const updateBox = useCallback(() => {
    const el = elRef.current;
    const img = selImg?.img;
    if (!img || !el || !el.contains(img)) {
      setBox(null);
      return;
    }
    const r = img.getBoundingClientRect();
    // 滚出编辑框可视区时隐藏锚点
    const er = el.getBoundingClientRect();
    if (r.bottom < er.top || r.top > er.bottom) {
      setBox(null);
      return;
    }
    setBox({ x: r.left, y: r.top, w: r.width, h: r.height });
  }, [selImg]);
  useLayoutEffect(() => {
    updateBox();
    const img = selImg?.img;
    if (!img) return;
    // 滚动（编辑框 / 弹窗）、窗口缩放、图片自身尺寸变化时跟随
    const onMove = () => updateBox();
    window.addEventListener("scroll", onMove, true);
    window.addEventListener("resize", onMove);
    const ro = new ResizeObserver(onMove);
    ro.observe(img);
    if (elRef.current) ro.observe(elRef.current);
    return () => {
      window.removeEventListener("scroll", onMove, true);
      window.removeEventListener("resize", onMove);
      ro.disconnect();
    };
  }, [selImg, updateBox]);

  /** 修改 pos 处图片节点的属性 */
  const setImageAttrs = (pos: number, attrs: Record<string, unknown>) => {
    const view = viewRef.current;
    const node = view?.state.doc.nodeAt(pos);
    if (!view || !node || node.type.name !== "image") return;
    const tr = view.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, ...attrs });
    tr.setSelection(NodeSelection.create(tr.doc, pos));
    view.dispatch(tr);
  };

  const onHandleDown = (handle: Handle) => (e: React.PointerEvent<HTMLSpanElement>) => {
    const el = elRef.current;
    const cur = selImg;
    if (e.button !== 0 || !el || !cur) return;
    const { img, pos } = cur;
    e.preventDefault();
    e.stopPropagation();
    const r = img.getBoundingClientRect();
    // 百分比宽度的基准：图片所在段落的内容宽度
    const host = img.parentElement ?? el;
    const cs = getComputedStyle(host);
    const maxW = Math.max(MIN_IMG, host.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight));
    const ratio = r.width / Math.max(1, r.height);
    const sx = handle.includes("e") ? 1 : handle.includes("w") ? -1 : 0;
    const sy = handle.includes("s") ? 1 : handle.includes("n") ? -1 : 0;
    const x0 = e.clientX;
    const y0 = e.clientY;
    let w = r.width;
    let h = r.height;
    const target = e.currentTarget;
    target.setPointerCapture(e.pointerId);
    setResizing(true);
    const move = (ev: PointerEvent) => {
      const dx = (ev.clientX - x0) * sx;
      const dy = (ev.clientY - y0) * sy;
      if (sx && sy) {
        // 四角：等比，取水平 / 垂直中变化更大的一方
        const dw = Math.abs(dx) >= Math.abs(dy * ratio) ? dx : dy * ratio;
        w = Math.min(maxW, Math.max(MIN_IMG, r.width + dw));
        h = w / ratio;
      } else if (sx) {
        w = Math.min(maxW, Math.max(MIN_IMG, r.width + dx));
        h = r.height;
      } else {
        w = r.width;
        h = Math.max(MIN_IMG, r.height + dy);
      }
      // 拖动中只改 DOM 预览，松手时一次性写回文档（一步撤销）
      img.style.width = `${((w / maxW) * 100).toFixed(1)}%`;
      img.style.height = "auto";
      img.style.aspectRatio = String(w / h);
      updateBox();
    };
    const up = () => {
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", up);
      target.removeEventListener("pointercancel", up);
      setResizing(false);
      // 宽度记为容器宽度的百分比（弹窗缩放时跟着变）；与原图比例一致时不记宽高比
      const nr = img.naturalWidth / Math.max(1, img.naturalHeight);
      const keep = Math.abs(w / h - nr) / nr < 0.02;
      const node = viewRef.current?.state.doc.nodeAt(pos);
      const base = parseAlt(String(node?.attrs.alt ?? "")).alt;
      setImageAttrs(pos, {
        alt: altWithSize(base, { pct: Math.min(100, (w / maxW) * 100), ratio: keep ? undefined : w / h }),
      });
      updateBox();
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", up);
    target.addEventListener("pointercancel", up);
  };

  // ---------- 双击图片：在查看窗口中打开（带标注工具栏），完成后替换回正文 ----------
  // token → 被编辑图片的原 src：回传时按 src 找回节点（期间文档可能已变动，位置不可靠）
  const viewingRef = useRef(new Map<string, string>());
  const openViewer = (img: HTMLImageElement) => {
    const token = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    viewingRef.current.set(token, img.getAttribute("src") || "");
    api
      .openImageViewer(img.src, img.naturalWidth, img.naturalHeight, t("ed.viewerTitle"), token)
      .catch(console.error);
  };
  useEffect(() => {
    const un = listen<{ token: string; src: string }>("image-edited", (e) => {
      const { token, src } = e.payload;
      const old = viewingRef.current.get(token);
      viewingRef.current.delete(token);
      const view = viewRef.current;
      if (old == null || !view || !src.startsWith("data:image/")) return;
      let found = -1;
      view.state.doc.descendants((n, p) => {
        if (found >= 0) return false;
        if (n.type.name === "image" && n.attrs.src === old) found = p;
        return true;
      });
      if (found < 0) return;
      const node = view.state.doc.nodeAt(found)!;
      view.dispatch(view.state.tr.setNodeMarkup(found, undefined, { ...node.attrs, src }));
    });
    return () => {
      void un.then((f) => f());
    };
  }, []);

  /** 事件目标是编辑器里的图片时返回它与文档位置 */
  const imageAt = (target: EventTarget): { img: HTMLImageElement; pos: number } | null => {
    const view = viewRef.current;
    if (!view || !(target instanceof HTMLImageElement) || !view.dom.contains(target)) return null;
    const pos = view.posAtDOM(target, 0);
    const node = view.state.doc.nodeAt(pos);
    return node?.type.name === "image" ? { img: target, pos } : null;
  };

  const selectImage = (pos: number) => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, pos)));
    view.focus();
  };

  const removeImage = (pos: number) => {
    const view = viewRef.current;
    const node = view?.state.doc.nodeAt(pos);
    if (!view || !node || node.type.name !== "image") return;
    view.dispatch(view.state.tr.delete(pos, pos + node.nodeSize));
    view.focus();
  };

  const onDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const hit = imageAt(e.target);
    if (!hit) return;
    e.preventDefault();
    openViewer(hit.img);
  };

  /** 右键图片：仅「查看（标注窗口）/ 删除」 */
  const onContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
    const hit = imageAt(e.target);
    if (!hit) return;
    e.preventDefault();
    e.stopPropagation();
    selectImage(hit.pos);
    setMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        { label: t("ed.viewImage"), onClick: () => openViewer(hit.img) },
        { label: t("ed.deleteImage"), danger: true, onClick: () => removeImage(hit.pos) },
      ],
    });
  };

  // 菜单打开时 Esc 只关菜单，不冒泡到编辑弹窗（弹窗的 Esc 会关掉整个编辑器）
  useEffect(() => {
    if (!menu) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopImmediatePropagation();
      setMenu(null);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [menu]);

  // 点到编辑框空白处（正文下方）：聚焦并把光标放到末尾
  const onMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    const view = viewRef.current;
    if (!view || e.button !== 0 || (e.target !== elRef.current && e.target !== bodyRef.current)) return;
    e.preventDefault();
    view.dispatch(view.state.tr.setSelection(Selection.atEnd(view.state.doc)));
    view.focus();
  };

  // 焦点离开整个编辑区时才算失焦（锚点 / 菜单都在编辑区之外的 portal 里，按下时不抢焦点）
  const handleBlur = (e: React.FocusEvent<HTMLDivElement>) => {
    if (e.relatedTarget instanceof Node && elRef.current?.contains(e.relatedTarget)) return;
    onBlur?.();
  };

  // 菜单 portal 到 .panel：position: fixed 不受弹窗布局影响，且仍算「面板内」点击（不触发弹窗点外关闭）
  const menuHost = (elRef.current?.closest(".panel") as HTMLElement | null) ?? document.body;
  // 宿主若带 transform / filter 会成为 fixed 的包含块，锚点坐标需扣掉宿主偏移
  const origin = fixedOrigin(menuHost);

  return (
    <>
      <div
        ref={elRef}
        className={"rt-editor md" + (className ? " " + className : "") + (empty ? " is-empty" : "")}
        style={{ ["--rt-ph" as string]: JSON.stringify(placeholder ?? "") }}
        onMouseDown={onMouseDown}
        onDoubleClick={onDoubleClick}
        onContextMenu={onContextMenu}
        onKeyDown={onKeyDown}
        onBlur={handleBlur}
      >
        <MdToolbar active={active} onAction={onToolbar} />
        <div ref={bodyRef} className="rt-body" />
      </div>
      {box &&
        createPortal(
          <div
            className={"rt-img-box" + (resizing ? " resizing" : "")}
            style={{ left: box.x - origin.x, top: box.y - origin.y, width: box.w, height: box.h }}
          >
            {HANDLES.map((h) => (
              <span
                key={h}
                className={`rt-img-handle ${h}`}
                onPointerDown={onHandleDown(h)}
                // 不抢编辑框焦点 / 不改选区（保持图片选中）
                onMouseDown={(e) => e.preventDefault()}
              />
            ))}
          </div>,
          menuHost,
        )}
      {menu && createPortal(<ContextMenu menu={menu} onClose={() => setMenu(null)} z={3000} />, menuHost)}
    </>
  );
});

export default MarkdownEditor;
