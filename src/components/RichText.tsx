import { memo, useMemo } from "react";
import { Marked } from "marked";
import DOMPurify from "dompurify";
import i18next from "i18next";
import { DATA_URL_RE, parseAlt } from "../inlineImages";

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// 内联图片的 data URL 动辄几十万字符。macOS WebView（JavaScriptCore）的正则在这种
// 超长输入上会匹配失败，marked 于是把整段 `![图片](data:...)` 当普通文字输出：
// 图片不显示，几十万个不含空格的字符还会让 WebKit 排版卡死（整个页面无响应，
// 鼠标唤出 / 托盘菜单都没反应）。解析前先把 data URL 换成短占位，渲染图片时再换回
const DATA_PH = "rt-data-url:";
const DATA_PH_RE = /rt-data-url:(\d+)/g;
/** 当前这次 parse 的 data URL 表（parse 同步执行，渲染器里直接读） */
let dataUrls: string[] = [];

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
      const src = href.startsWith(DATA_PH) ? (dataUrls[Number(href.slice(DATA_PH.length))] ?? "") : href;
      const style = pct
        ? ` style="width:${pct}%;height:auto${ratio ? `;aspect-ratio:${ratio}` : ""}"`
        : "";
      return `<img class="rt-img" src="${esc(src)}" alt="${esc(alt)}"${style}>`;
    },
  },
});

function render(text: string): string {
  const urls: string[] = [];
  const short = text.replace(DATA_URL_RE, (m) => `${DATA_PH}${urls.push(m) - 1}`);
  dataUrls = urls;
  try {
    const html = md.parse(short, { async: false }) as string;
    // 不在图片标记里的 data URL（不是 ![](...) 语法）按文字显示为图片占位，不还原成超长原文
    return html.replace(DATA_PH_RE, `[${i18next.t("ed.image")}]`);
  } finally {
    dataUrls = [];
  }
}

/** Markdown 正文的只读展示（卡片正文 / 笔记本列表预览 / 回收站共用） */
function RichText({ text }: { text: string }) {
  const html = useMemo(() => DOMPurify.sanitize(render(text ?? "")), [text]);
  return <div className="md md-view" dangerouslySetInnerHTML={{ __html: html }} />;
}

export default memo(RichText);
