import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import WindowDialog, { type Rect } from "./WindowDialog";
import ImageEditor from "./ImageEditor";
import DateTimeField from "./DateTimeField";
import { emptyTodoDraft, type TodoDraft } from "./TodoFields";
import type { Countdown, Todo } from "../types";

/** 编辑弹窗的三种形态：纯便笺 / 待办 / 倒计时 */
export type ComposeMode = "note" | "todo" | "countdown";

/**
 * 统一编辑草稿：便笺 / 待办 / 倒计时共用一份字段。
 * 切换形态时字段原样保留（待办 ↔ 倒计时共用 endAt），确认时按 mode 落库。
 */
export interface ComposeDraft extends TodoDraft {
  mode: ComposeMode;
}

export const noteCompose = (text: string): ComposeDraft => ({
  ...emptyTodoDraft(),
  mode: "note",
  text,
});

export const todoCompose = (t: Todo): ComposeDraft => ({
  mode: "todo",
  title: t.title,
  text: t.text,
  startAt: t.startAt,
  endAt: t.endAt,
  repeat: t.repeat,
  remindStart: t.remindStart,
  remindEnd: t.remindEnd,
});

export const countdownCompose = (c: Countdown): ComposeDraft => ({
  ...emptyTodoDraft(),
  mode: "countdown",
  title: c.title,
  text: c.text,
  endAt: c.endAt,
});

/** 草稿是否「什么都没填」（新建时据此丢弃空壳） */
export function isBlankCompose(d: ComposeDraft): boolean {
  if (d.mode === "note") return !d.text.trim();
  return !d.title.trim() && !d.text.trim() && !d.startAt && !d.endAt;
}

/** 左侧时间面板宽度（弹窗向左长出这么宽，正文区原地不动） */
const SIDE_W = 256;

const CheckIcon = () => (
  <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden>
    <path
      d="M2.5 8.6 L6.2 12.3 L13.5 4.4"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      fill="none"
    />
  </svg>
);

const ClockIcon = () => (
  <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden>
    <circle cx="8" cy="8" r="6.2" stroke="currentColor" strokeWidth="1.5" fill="none" />
    <path
      d="M8 4.6 V8 L10.4 9.6"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      fill="none"
    />
  </svg>
);

const TodoIcon = () => (
  <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden>
    <rect x="2" y="2" width="12" height="12" rx="3" stroke="currentColor" strokeWidth="1.5" fill="none" />
    <path
      d="M5 8.2 L7.2 10.4 L11 6"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      fill="none"
    />
  </svg>
);

const HourglassIcon = () => (
  <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden>
    <path
      d="M4 2 H12 M4 14 H12 M5 2 C5 6 11 6 11 8 C11 10 5 10 5 14 M11 2 C11 6 5 6 5 8 C5 10 11 10 11 14"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      fill="none"
    />
  </svg>
);

/**
 * 统一编辑弹窗（便笺入口）：正文永远在右侧主区；
 * 标题栏的时钟按钮展开左侧垂直面板——默认转为「待办」，面板顶部可切到「倒计时」，
 * 标题 / 时间 / 重复 / 提醒等配置都在面板里。再点一次时钟（或面板底部「转回便笺」）收起面板，
 * 回到纯便笺。确认后按最终形态保存（形态变了由调用方负责转换数据与绳上卡片）。
 */
export default function ComposeEditor({
  id,
  initial,
  onRect,
  onSubmit,
  onClose,
  z,
  onFocus,
}: {
  /** 弹窗 DOM id（多个编辑窗并存，各自唯一） */
  id: string;
  initial: ComposeDraft;
  onRect: (r: Rect | null) => void;
  onSubmit: (draft: ComposeDraft) => void;
  /** 关闭（× / Esc）：带上当前草稿，便于调用方判断是否需要丢弃 */
  onClose: (draft: ComposeDraft) => void;
  z?: number;
  onFocus?: () => void;
}) {
  const { t } = useTranslation();
  const uid = useId();
  const [draft, setDraft] = useState(initial);
  const set = (patch: Partial<ComposeDraft>) => setDraft((d) => ({ ...d, ...patch }));
  const timed = draft.mode !== "note";

  const submit = () => onSubmit(draft);
  const toggleTime = () => set({ mode: timed ? "note" : "todo" });

  const title = t(
    draft.mode === "todo" ? "ed.todo" : draft.mode === "countdown" ? "ed.countdown" : "ed.note",
  );
  const saveLabel = t(
    draft.mode === "todo" ? "ed.saveTodo" : draft.mode === "countdown" ? "ed.saveCountdown" : "ed.saveNote",
  );

  // 提醒：勾选框 + 分钟数（面板窄，每项独占一行）
  const remind = (key: "remindStart" | "remindEnd", label: string) => {
    const v = draft[key];
    const cid = `${uid}-${key}`;
    return (
      <div className={"todo-rem" + (v != null ? " on" : "")}>
        <input
          type="checkbox"
          id={cid}
          checked={v != null}
          onChange={(e) => set({ [key]: e.target.checked ? (v ?? 5) : null })}
        />
        <label htmlFor={cid}>{label}</label>
        <span className="todo-rem-val">
          <input
            type="number"
            className="todo-num"
            min={1}
            max={1440}
            disabled={v == null}
            value={v ?? ""}
            onChange={(e) => set({ [key]: Math.max(1, Math.min(1440, Number(e.target.value) || 1)) })}
          />
          <span className="todo-unit">{t("tf.minutesBefore")}</span>
        </span>
      </div>
    );
  };

  return (
    <WindowDialog
      id={id}
      sizeId="compose-editor"
      title={title}
      width={640}
      resizable
      leftExtra={timed ? SIDE_W : 0}
      onRect={onRect}
      onClose={() => onClose(draft)}
      bodyClassName="note-editor-body cmp-body"
      z={z}
      onFocus={onFocus}
      headRight={
        <>
          <button
            className={"wdlg-btn cmp-time-btn" + (timed ? " on" : "")}
            onClick={toggleTime}
            aria-pressed={timed}
            aria-label={t(timed ? "ed.removeTime" : "ed.setTime")}
            title={t(timed ? "ed.removeTime" : "ed.setTime")}
          >
            <ClockIcon />
          </button>
          <button
            className="wdlg-btn wdlg-ok"
            onClick={submit}
            aria-label={saveLabel}
            title={t("ed.saveHint")}
          >
            <CheckIcon />
          </button>
        </>
      }
    >
      <div
        className="wdlg-fill cmp-wrap"
        onKeyDown={(e) => {
          // 输入框内的按键不冒泡到面板（避免误触发窗口级快捷键）
          e.stopPropagation();
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            submit();
          }
        }}
      >
        {timed && (
          <aside className="cmp-side" style={{ width: SIDE_W - 10 }}>
            <div className="cmp-side-in">
              <div className="cmp-seg" role="tablist" aria-label={t("ed.timePanel")}>
                <button
                  role="tab"
                  aria-selected={draft.mode === "todo"}
                  className={"cmp-seg-btn" + (draft.mode === "todo" ? " on" : "")}
                  onClick={() => set({ mode: "todo" })}
                >
                  <TodoIcon />
                  {t("ed.todo")}
                </button>
                <button
                  role="tab"
                  aria-selected={draft.mode === "countdown"}
                  className={"cmp-seg-btn" + (draft.mode === "countdown" ? " on" : "")}
                  onClick={() => set({ mode: "countdown" })}
                >
                  <HourglassIcon />
                  {t("ed.countdown")}
                </button>
              </div>

              <div className="cmp-side-scroll">
                <div className="todo-fld">
                  <span className="todo-lbl">{t("tf.title")}</span>
                  <input
                    className="todo-input"
                    value={draft.title}
                    placeholder={t("ed.titlePh")}
                    spellCheck={false}
                    onChange={(e) => set({ title: e.target.value })}
                  />
                </div>

                {draft.mode === "todo" ? (
                  <>
                    <div className="todo-fld">
                      <span className="todo-lbl">{t("tf.startAt")}</span>
                      <DateTimeField value={draft.startAt} onChange={(ms) => set({ startAt: ms })} />
                    </div>
                    <div className="todo-fld">
                      <span className="todo-lbl">{t("tf.endAt")}</span>
                      <DateTimeField value={draft.endAt} onChange={(ms) => set({ endAt: ms })} />
                    </div>
                    <div className="cmp-sep" />
                    <div className="todo-check-row">
                      <input
                        type="checkbox"
                        id={`${uid}-repeat`}
                        checked={draft.repeat}
                        onChange={(e) => set({ repeat: e.target.checked })}
                      />
                      <label htmlFor={`${uid}-repeat`}>{t("tf.repeat")}</label>
                    </div>
                    {remind("remindStart", t("tf.remindStart"))}
                    {remind("remindEnd", t("tf.remindEnd"))}
                  </>
                ) : (
                  <>
                    <div className="todo-fld">
                      <span className="todo-lbl">{t("cf.endAt")}</span>
                      <DateTimeField value={draft.endAt} onChange={(ms) => set({ endAt: ms })} />
                    </div>
                    <p className="cmp-hint">{t("ed.cdHint")}</p>
                  </>
                )}
              </div>

              <button
                className="cmp-to-note"
                onClick={() => set({ mode: "note" })}
                title={t("ed.removeTime")}
              >
                <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden>
                  <path
                    d="M6 3.5 L2.8 6.7 L6 9.9 M3.2 6.7 H10 A3.2 3.2 0 0 1 10 13.1 H7.5"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    fill="none"
                  />
                </svg>
                {t("ed.toNote")}
              </button>
            </div>
          </aside>
        )}
        <div className="cmp-main">
          <ImageEditor
            autoFocus
            className="note-input"
            value={draft.text}
            placeholder={t("ed.ph")}
            onChange={(text) => set({ text })}
          />
        </div>
      </div>
    </WindowDialog>
  );
}
