import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { listen } from "@tauri-apps/api/event";
import { api } from "../api";
import ContextMenu, { MenuState } from "./ContextMenu";
import { ImageSize, applyImageSize, imageFileToDataUrl, imageMark, readImageSize, splitImages } from "../inlineImages";

/**
 * 所见即所得的正文输入框（contenteditable）：文字 + 内联图片。
 * - value / onChange 仍是纯文本正文，图片以 `![图片](data URL)` 标记内嵌；
 * - 粘贴图片立即以图片展示；粘贴文字一律按纯文本插入（不带网页格式）；
 * - 非受控：DOM 只在挂载 / 外部改了 value 时按 value 重建，输入时由 DOM 反序列化回正文。
 */

const BLOCK = new Set(["DIV", "P", "LI", "H1", "H2", "H3", "H4", "H5", "H6", "PRE", "BLOCKQUOTE"]);

/** DOM → 正文。块元素换行；<br> 换行（末尾占位的除外）；data URL 图片转回图片标记 */
function serialize(root: HTMLElement): string {
  let out = "";
  const walk = (node: Node) => {
    node.childNodes.forEach((child, idx, list) => {
      if (child.nodeType === Node.TEXT_NODE) {
        out += (child as Text).data;
        return;
      }
      if (!(child instanceof HTMLElement)) return;
      const tag = child.tagName;
      if (tag === "BR") {
        // 末尾的 <br>（块内或整体末尾）是浏览器为显示空行补的占位符，不算换行
        if (idx !== list.length - 1) out += "\n";
        return;
      }
      if (tag === "IMG") {
        const src = child.getAttribute("src") || "";
        if (src.startsWith("data:image/")) {
          out += imageMark(src, child.getAttribute("alt") || "", readImageSize(child));
        }
        return;
      }
      const block = BLOCK.has(tag);
      if (block && out && !out.endsWith("\n")) out += "\n";
      walk(child);
      if (block && child.nextSibling && !out.endsWith("\n")) out += "\n";
    });
  };
  walk(root);
  return out;
}

function makeImg(src: string, alt: string, size?: ImageSize): HTMLImageElement {
  const img = document.createElement("img");
  img.className = "rt-img";
  img.src = src;
  img.alt = alt;
  img.draggable = false;
  applyImageSize(img, size);
  return img;
}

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

type Handle = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";
const HANDLES: Handle[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];
/** 拖拽调整图片显示尺寸的最小边长 */
const MIN_IMG = 24;

/** 正文 → DOM（文字保留 \n，靠 white-space: pre-wrap 显示换行） */
function render(root: HTMLElement, text: string) {
  root.textContent = "";
  for (const s of splitImages(text)) {
    root.appendChild(s.type === "text" ? document.createTextNode(s.text) : makeImg(s.src, s.alt, s));
  }
}

/** 在当前选区（或末尾）插入节点，光标移到其后 */
function insertNodes(root: HTMLElement, range: Range | null, nodes: Node[]) {
  let r = range;
  if (!r || !root.contains(r.commonAncestorContainer)) {
    r = document.createRange();
    r.selectNodeContents(root);
    r.collapse(false);
  }
  r.deleteContents();
  const frag = document.createDocumentFragment();
  nodes.forEach((n) => frag.appendChild(n));
  const last = nodes[nodes.length - 1];
  r.insertNode(frag);
  const sel = window.getSelection();
  if (sel && last) {
    const after = document.createRange();
    after.setStartAfter(last);
    after.collapse(true);
    sel.removeAllRanges();
    sel.addRange(after);
  }
}

/** 把选区设到 range（不在编辑框内时落到末尾） */
function placeRange(root: HTMLElement, range: Range | null) {
  let r = range;
  if (!r || !root.contains(r.commonAncestorContainer)) {
    r = document.createRange();
    r.selectNodeContents(root);
    r.collapse(false);
  }
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(r);
}

const escAttr = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** 插入后补齐图片的 class / draggable（insertHTML 可能丢属性） */
function normalizeImgs(root: HTMLElement) {
  root.querySelectorAll("img").forEach((img) => {
    if (!img.classList.contains("rt-img")) img.classList.add("rt-img");
    img.draggable = false;
    // 清掉 insertHTML 可能带上的样式，只保留显示尺寸
    applyImageSize(img, readImageSize(img));
  });
}

/** 当前选区恰好框住一张图片时返回它（单击选中图片 / 键盘 Shift 选中都算） */
function selectedImage(root: HTMLElement): HTMLImageElement | null {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return null;
  const r = sel.getRangeAt(0);
  if (r.collapsed || r.startContainer !== r.endContainer || r.endOffset - r.startOffset !== 1) return null;
  const node = r.startContainer.childNodes[r.startOffset];
  return node instanceof HTMLImageElement && root.contains(node) ? node : null;
}

const ImageEditor = forwardRef<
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
>(function ImageEditor({ value, onChange, className, placeholder, autoFocus, onKeyDown, onBlur }, ref) {
  const { t } = useTranslation();
  const elRef = useRef<HTMLDivElement>(null);
  const lastRef = useRef<string | null>(null);
  const [empty, setEmpty] = useState(!value);
  const [menu, setMenu] = useState<MenuState | null>(null);
  useImperativeHandle(ref, () => elRef.current as HTMLDivElement);

  // 挂载 / 外部修改 value：按正文重建 DOM（自己 onChange 回来的值不重建，免得光标跳走）
  useEffect(() => {
    const el = elRef.current;
    if (!el || value === lastRef.current) return;
    render(el, value);
    lastRef.current = value;
    setEmpty(!value);
  }, [value]);

  useEffect(() => {
    const el = elRef.current;
    if (!autoFocus || !el) return;
    el.focus();
    // 光标落到末尾（编辑已有内容时方便续写）
    const r = document.createRange();
    r.selectNodeContents(el);
    r.collapse(false);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(r);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 选中图片的高亮：跟随选区变化同步 is-selected
  useEffect(() => {
    const sync = () => {
      const el = elRef.current;
      if (!el) return;
      const cur = selectedImage(el);
      el.querySelectorAll("img.rt-img.is-selected").forEach((img) => {
        if (img !== cur) img.classList.remove("is-selected");
      });
      cur?.classList.add("is-selected");
      setSelImg(cur);
    };
    document.addEventListener("selectionchange", sync);
    return () => document.removeEventListener("selectionchange", sync);
  }, []);

  // ---------- 选中图片的拖拽锚点（四角等比缩放，四边单向拉伸） ----------
  const [selImg, setSelImg] = useState<HTMLImageElement | null>(null);
  const [box, setBox] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [resizing, setResizing] = useState(false);
  const updateBox = useCallback(() => {
    const el = elRef.current;
    if (!selImg || !el || !el.contains(selImg)) {
      setBox(null);
      return;
    }
    const r = selImg.getBoundingClientRect();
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
    if (!selImg) return;
    // 滚动（编辑框 / 弹窗）、窗口缩放、图片自身尺寸变化时跟随
    const onMove = () => updateBox();
    window.addEventListener("scroll", onMove, true);
    window.addEventListener("resize", onMove);
    const ro = new ResizeObserver(onMove);
    ro.observe(selImg);
    if (elRef.current) ro.observe(elRef.current);
    return () => {
      window.removeEventListener("scroll", onMove, true);
      window.removeEventListener("resize", onMove);
      ro.disconnect();
    };
  }, [selImg, updateBox]);

  const onHandleDown = (handle: Handle) => (e: React.PointerEvent<HTMLSpanElement>) => {
    const el = elRef.current;
    const img = selImg;
    if (e.button !== 0 || !el || !img) return;
    e.preventDefault();
    e.stopPropagation();
    const r = img.getBoundingClientRect();
    // 百分比宽度的基准：图片所在容器的内容宽度
    const box = img.parentElement ?? el;
    const cs = getComputedStyle(box);
    const maxW = Math.max(MIN_IMG, box.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight));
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
      applyImageSize(img, { pct: Math.min(100, (w / maxW) * 100), ratio: keep ? undefined : w / h });
      emitRef.current();
      updateBox();
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", up);
    target.addEventListener("pointercancel", up);
  };

  // ---------- 双击图片：在查看窗口中打开（带标注工具栏），完成后替换回正文 ----------
  // token → 图片元素：查看窗口确认后据此找回被编辑的那张图
  const viewingRef = useRef(new Map<string, HTMLImageElement>());
  const openViewer = (img: HTMLImageElement) => {
    const token = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    viewingRef.current.set(token, img);
    api
      .openImageViewer(img.src, img.naturalWidth, img.naturalHeight, t("ed.viewerTitle"), token)
      .catch(console.error);
  };
  useEffect(() => {
    const un = listen<{ token: string; src: string }>("image-edited", (e) => {
      const { token, src } = e.payload;
      const img = viewingRef.current.get(token);
      viewingRef.current.delete(token);
      const el = elRef.current;
      if (!img || !el || !el.contains(img) || !src.startsWith("data:image/")) return;
      img.src = src;
      emitRef.current();
    });
    return () => {
      void un.then((f) => f());
    };
  }, []);

  const onDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const el = elRef.current;
    const img = e.target;
    if (!el || !(img instanceof HTMLImageElement) || !el.contains(img)) return;
    e.preventDefault();
    openViewer(img);
  };

  /** 删除图片，光标落在原位置（走浏览器编辑栈，可 Ctrl+Z 撤销） */
  const removeImage = (img: HTMLImageElement) => {
    const el = elRef.current;
    if (!el || !el.contains(img)) return;
    el.focus({ preventScroll: true });
    selectImage(img);
    if (document.execCommand("delete", false)) {
      emit();
      return;
    }
    const parent = img.parentNode;
    const r = document.createRange();
    if (parent) {
      r.setStart(parent, Array.prototype.indexOf.call(parent.childNodes, img));
      r.collapse(true);
    }
    img.remove();
    el.focus({ preventScroll: true });
    const sel = window.getSelection();
    sel?.removeAllRanges();
    if (parent) sel?.addRange(r);
    emit();
  };

  const selectImage = (img: HTMLImageElement) => {
    const r = document.createRange();
    r.selectNode(img);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(r);
  };

  /** 右键图片：仅「查看（系统默认程序打开）/ 删除」 */
  const onContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
    const el = elRef.current;
    const img = e.target;
    if (!el || !(img instanceof HTMLImageElement) || !el.contains(img)) return;
    e.preventDefault();
    e.stopPropagation();
    el.focus({ preventScroll: true });
    selectImage(img);
    setMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        {
          label: t("ed.viewImage"),
          onClick: () => openViewer(img),
        },
        { label: t("ed.deleteImage"), danger: true, onClick: () => removeImage(img) },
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

  /** 单击图片：选中整张图片（随后 Delete / Backspace 可删除） */
  const onMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    const el = elRef.current;
    const img = e.target;
    if (!el || !(img instanceof HTMLImageElement) || !el.contains(img)) return;
    if (e.button !== 0) return; // 右键交给 onContextMenu
    e.preventDefault();
    el.focus({ preventScroll: true });
    selectImage(img);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const el = elRef.current;
    if (el && (e.key === "Delete" || e.key === "Backspace")) {
      const img = selectedImage(el);
      if (img) {
        e.preventDefault();
        removeImage(img);
        return;
      }
    }
    onKeyDown?.(e);
  };

  const emit = () => {
    const el = elRef.current;
    if (!el) return;
    const v = serialize(el);
    lastRef.current = v;
    setEmpty(!v);
    onChange(v);
  };
  // 异步回调（查看窗口回传 / 锚点拖拽结束）里用最新的 emit（onChange 可能已换）
  const emitRef = useRef(emit);
  emitRef.current = emit;

  const insertImages = (files: File[], range: Range | null) => {
    const label = t("ed.image");
    Promise.all(files.map((f) => imageFileToDataUrl(f)))
      .then((urls) => {
        const el = elRef.current;
        if (!el) return;
        el.focus();
        // insertHTML 走浏览器编辑栈（可 Ctrl+Z 撤销）；不支持时手动插入
        placeRange(el, range);
        const html = urls
          .map((u) => `<img class="rt-img" src="${escAttr(u)}" alt="${escAttr(label)}" draggable="false">`)
          .join("");
        if (document.execCommand("insertHTML", false, html)) normalizeImgs(el);
        else insertNodes(el, range, urls.map((u) => makeImg(u, label)));
        emit();
      })
      .catch(console.error);
  };

  const imageFiles = (dt: DataTransfer) => {
    const files = Array.from(dt.files).filter((f) => f.type.startsWith("image/"));
    if (files.length > 0) return files;
    // 兜底：部分 WebKit（macOS）版本粘贴图片时 files 为空，只在 items 里给出
    return Array.from(dt.items ?? [])
      .filter((it) => it.kind === "file" && it.type.startsWith("image/"))
      .map((it) => it.getAsFile())
      .filter((f): f is File => !!f);
  };

  const onPaste = (e: React.ClipboardEvent<HTMLDivElement>) => {
    e.preventDefault();
    const files = imageFiles(e.clipboardData);
    const sel = window.getSelection();
    const range = sel && sel.rangeCount > 0 ? sel.getRangeAt(0).cloneRange() : null;
    if (files.length > 0) {
      insertImages(files, range);
      return;
    }
    const text = e.clipboardData.getData("text/plain");
    if (!text) return;
    // insertText 走浏览器编辑栈（可撤销）；不支持时手动插入文本节点
    if (!document.execCommand("insertText", false, text)) {
      const el = elRef.current;
      if (el) insertNodes(el, range, [document.createTextNode(text)]);
      emit();
    }
  };

  const onDrop = (e: React.DragEvent<HTMLDivElement>) => {
    const files = imageFiles(e.dataTransfer);
    const text = e.dataTransfer.getData("text/plain");
    if (files.length === 0 && !text) return;
    e.preventDefault();
    // 落点处的光标位置
    const doc = document as Document & {
      caretRangeFromPoint?: (x: number, y: number) => Range | null;
    };
    const range = doc.caretRangeFromPoint?.(e.clientX, e.clientY) ?? null;
    if (files.length > 0) insertImages(files, range);
    else {
      const el = elRef.current;
      if (!el) return;
      el.focus();
      placeRange(el, range);
      if (!document.execCommand("insertText", false, text)) {
        insertNodes(el, range, [document.createTextNode(text)]);
      }
      emit();
    }
  };

  // 菜单 portal 到 .panel：position: fixed 不受弹窗布局影响，且仍算「面板内」点击（不触发弹窗点外关闭）
  const menuHost = (elRef.current?.closest(".panel") as HTMLElement | null) ?? document.body;
  // 宿主若带 transform / filter 会成为 fixed 的包含块，锚点坐标需扣掉宿主偏移
  const origin = fixedOrigin(menuHost);

  return (
    <>
    <div
      ref={elRef}
      className={"rt-editor" + (className ? " " + className : "") + (empty ? " is-empty" : "")}
      contentEditable
      suppressContentEditableWarning
      spellCheck={false}
      role="textbox"
      aria-multiline
      data-placeholder={placeholder}
      onInput={emit}
      onPaste={onPaste}
      onDrop={onDrop}
      onMouseDown={onMouseDown}
      onDoubleClick={onDoubleClick}
      onContextMenu={onContextMenu}
      onKeyDown={handleKeyDown}
      onBlur={onBlur}
    />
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

export default ImageEditor;
