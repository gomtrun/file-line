import { memo, useMemo } from "react";
import { Marked } from "marked";
import DOMPurify from "dompurify";
import { parseAlt } from "../inlineImages";

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// 与编辑器一致：单个换行即换行（旧的纯文本正文照常显示）；原始 HTML 一律按文字显示，
// 只有编辑器为保留空行写入的独立 <br /> 还原成换行
const md = new Marked({
  gfm: true,
  breaks: true,
  renderer: {
    html({ text }) {
      return /^\s*<br\s*\/?>\s*$/i.test(text) ? "<br>" : esc(text);
    },
    image({ href, text }) {
      const { alt, pct, ratio } = parseAlt(text);
      const style = pct
        ? ` style="width:${pct}%;height:auto${ratio ? `;aspect-ratio:${ratio}` : ""}"`
        : "";
      return `<img class="rt-img" src="${esc(href)}" alt="${esc(alt)}"${style}>`;
    },
  },
});

/** Markdown 正文的只读展示（卡片正文 / 笔记本列表预览 / 回收站共用） */
function RichText({ text }: { text: string }) {
  const html = useMemo(
    () => DOMPurify.sanitize(md.parse(text ?? "", { async: false }) as string),
    [text],
  );
  return <div className="md md-view" dangerouslySetInnerHTML={{ __html: html }} />;
}

export default memo(RichText);
