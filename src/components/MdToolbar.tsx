import { useTranslation } from "react-i18next";

/** 工具栏动作 */
export type MdAction =
  | "undo"
  | "redo"
  | "h1"
  | "h2"
  | "h3"
  | "bold"
  | "italic"
  | "strike"
  | "code"
  | "bullet"
  | "ordered"
  | "task"
  | "quote"
  | "codeBlock"
  | "hr"
  | "table";

/** 光标处已生效的格式（按钮高亮；再点一次即取消） */
export type MdActive = Partial<Record<MdAction, boolean>>;

// 16×16 线性图标；文字类按钮（H1 / B / I …）直接用字形
const ICON: Partial<Record<MdAction, string[]>> = {
  undo: ["M6 3 2.5 6.5 6 10", "M2.5 6.5H10a3.5 3.5 0 0 1 0 7H8"],
  redo: ["M10 3l3.5 3.5L10 10", "M13.5 6.5H6a3.5 3.5 0 0 0 0 7h2"],
  bullet: ["M6 4h8", "M6 8h8", "M6 12h8", "M2.5 4h.01", "M2.5 8h.01", "M2.5 12h.01"],
  ordered: ["M7 4h7", "M7 8h7", "M7 12h7", "M2.5 3 3.5 2.5V6", "M2.3 9.5h2l-2 2.5h2"],
  task: ["M2 3h4v4H2Z", "M2.8 5 3.8 6 5.4 4", "M8 5h6", "M2 10h4v4H2Z", "M8 12h6"],
  quote: ["M3 3v10", "M6 5h8", "M6 8h8", "M6 11h5"],
  code: ["M5.5 4.5 2 8l3.5 3.5", "M10.5 4.5 14 8l-3.5 3.5"],
  codeBlock: ["M2 2.5h12v11H2Z", "M6 6 4.5 8 6 10", "M10 6l1.5 2L10 10"],
  hr: ["M2 8h12", "M5 4.5h6", "M5 11.5h6"],
  table: ["M2 3h12v10H2Z", "M2 6.5h12", "M2 10h12", "M6.5 3v10"],
};

const GROUPS: MdAction[][] = [
  ["undo", "redo"],
  ["h1", "h2", "h3"],
  ["bold", "italic", "strike", "code"],
  ["bullet", "ordered", "task", "quote"],
  ["codeBlock", "hr", "table"],
];

const GLYPH: Partial<Record<MdAction, JSX.Element>> = {
  h1: <span className="md-tb-glyph">H1</span>,
  h2: <span className="md-tb-glyph">H2</span>,
  h3: <span className="md-tb-glyph">H3</span>,
  bold: <span className="md-tb-glyph b">B</span>,
  italic: <span className="md-tb-glyph i">I</span>,
  strike: <span className="md-tb-glyph s">S</span>,
};

export default function MdToolbar({ active, onAction }: { active: MdActive; onAction: (a: MdAction) => void }) {
  const { t } = useTranslation();
  return (
    <div
      className="md-toolbar"
      // 不抢编辑区焦点 / 不丢选区：按钮作用在当前选中的文字上
      onMouseDown={(e) => e.preventDefault()}
    >
      {GROUPS.map((g, gi) => (
        <div className="md-tb-group" key={gi}>
          {g.map((a) => (
            <button
              key={a}
              type="button"
              tabIndex={-1}
              className={"md-tb-btn" + (active[a] ? " on" : "")}
              title={t(`md.${a}`)}
              onClick={() => onAction(a)}
            >
              {GLYPH[a] ?? (
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  {ICON[a]!.map((d, i) => (
                    <path key={i} d={d} />
                  ))}
                </svg>
              )}
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}
