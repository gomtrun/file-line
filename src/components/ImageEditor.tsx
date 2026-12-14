import { forwardRef, lazy, Suspense, type ComponentProps } from "react";

// Markdown 编辑器（Milkdown + remark 解析链，体积约 1.2 MB）按需加载：
// 主包被所有窗口共用（含对打开速度敏感的截图窗口），只有打开编辑框时才拉取
const MarkdownEditor = lazy(() => import("./MarkdownEditor"));

type Props = ComponentProps<typeof MarkdownEditor>;

const ImageEditor = forwardRef<HTMLDivElement | null, Omit<Props, "ref">>(function ImageEditor(props, ref) {
  return (
    <Suspense
      // 加载期间占位：同样的外框尺寸，避免弹窗跳动
      fallback={<div className={"rt-editor md" + (props.className ? " " + props.className : "")} />}
    >
      <MarkdownEditor ref={ref} {...props} />
    </Suspense>
  );
});

export default ImageEditor;
