import { memo, useMemo } from "react";
import { imageSizeStyle, splitImages } from "../inlineImages";

/** 纯文本 + 内联图片的只读展示（卡片正文 / 编辑框预览 / 回收站共用） */
function RichText({ text }: { text: string }) {
  const segs = useMemo(() => splitImages(text), [text]);
  return (
    <>
      {segs.map((s, i) =>
        s.type === "text" ? (
          <span key={i}>{s.text}</span>
        ) : (
          <img
            key={i}
            className="rt-img"
            src={s.src}
            alt={s.alt}
            style={imageSizeStyle(s)}
            draggable={false}
          />
        )
      )}
    </>
  );
}

export default memo(RichText);
