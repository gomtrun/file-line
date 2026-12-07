import { useTranslation } from "react-i18next";
import type { Todo } from "../types";
import DateTimeField from "./DateTimeField";
import ImageEditor from "./ImageEditor";

/** 待办编辑草稿（创建 / 编辑弹窗与笔记本右侧面板共用） */
export interface TodoDraft {
  title: string;
  text: string;
  startAt: number;
  endAt: number;
  repeat: boolean;
  remindStart: number | null;
  remindEnd: number | null;
}

export const emptyTodoDraft = (): TodoDraft => ({
  title: "",
  text: "",
  startAt: 0,
  endAt: 0,
  repeat: false,
  remindStart: null,
  remindEnd: null,
});

export const todoDraftOf = (t: Todo): TodoDraft => ({
  title: t.title,
  text: t.text,
  startAt: t.startAt,
  endAt: t.endAt,
  repeat: t.repeat,
  remindStart: t.remindStart,
  remindEnd: t.remindEnd,
});

/**
 * 待办表单字段：标题 / 内容 / 开始时间 / 结束时间 / 是否重复 /
 * 开始前提醒（分钟）/ 结束前提醒（分钟）。
 * 创建弹窗与笔记本右侧编辑面板共用同一份字段。
 */
export default function TodoFields({
  value,
  onChange,
}: {
  value: TodoDraft;
  onChange: (d: TodoDraft) => void;
}) {
  const { t } = useTranslation();
  const set = (patch: Partial<TodoDraft>) => onChange({ ...value, ...patch });
  // 勾选提醒时给个默认分钟数（之后用户可自己改）
  const remindVal = (n: number | null, fallback: number) => n ?? fallback;

  return (
    <div className="todo-form">
      <div className="todo-fld">
        <span className="todo-lbl">{t("tf.title")}</span>
        <input
          className="todo-input"
          value={value.title}
          placeholder={t("tf.titlePh")}
          spellCheck={false}
          onChange={(e) => set({ title: e.target.value })}
          onKeyDown={(e) => e.stopPropagation()}
        />
      </div>
      <div className="todo-fld">
        <span className="todo-lbl">{t("tf.content")}</span>
        <ImageEditor
          className="todo-input todo-ta"
          value={value.text}
          placeholder={t("tf.contentPh")}
          onChange={(text) => set({ text })}
          onKeyDown={(e) => e.stopPropagation()}
        />
      </div>
      <div className="todo-fld">
        <span className="todo-lbl">{t("tf.startAt")}</span>
        <DateTimeField
          value={value.startAt}
          onChange={(ms) => set({ startAt: ms })}
        />
      </div>
      <div className="todo-fld">
        <span className="todo-lbl">{t("tf.endAt")}</span>
        <DateTimeField
          value={value.endAt}
          onChange={(ms) => set({ endAt: ms })}
        />
      </div>
      <div className="todo-check-row">
        <input
          type="checkbox"
          id="todo-repeat"
          checked={value.repeat}
          onChange={(e) => set({ repeat: e.target.checked })}
          onKeyDown={(e) => e.stopPropagation()}
        />
        <label htmlFor="todo-repeat">{t("tf.repeat")}</label>
      </div>
      <div className="todo-fld-row">
        <div className={"todo-rem" + (value.remindStart != null ? " on" : "")}>
          <input
            type="checkbox"
            id="todo-remind-start"
            checked={value.remindStart != null}
            onChange={(e) =>
              set({ remindStart: e.target.checked ? remindVal(value.remindStart, 5) : null })
            }
            onKeyDown={(e) => e.stopPropagation()}
          />
          <label htmlFor="todo-remind-start">{t("tf.remindStart")}</label>
          <span className="todo-rem-val">
            <input
              type="number"
              className="todo-num"
              min={1}
              max={1440}
              disabled={value.remindStart == null}
              value={value.remindStart ?? ""}
              onChange={(e) =>
                set({
                  remindStart: Math.max(1, Math.min(1440, Number(e.target.value) || 1)),
                })
              }
              onKeyDown={(e) => e.stopPropagation()}
            />
            <span className="todo-unit">{t("tf.minutesBefore")}</span>
          </span>
        </div>
        <div className={"todo-rem" + (value.remindEnd != null ? " on" : "")}>
          <input
            type="checkbox"
            id="todo-remind-end"
            checked={value.remindEnd != null}
            onChange={(e) =>
              set({ remindEnd: e.target.checked ? remindVal(value.remindEnd, 5) : null })
            }
            onKeyDown={(e) => e.stopPropagation()}
          />
          <label htmlFor="todo-remind-end">{t("tf.remindEnd")}</label>
          <span className="todo-rem-val">
            <input
              type="number"
              className="todo-num"
              min={1}
              max={1440}
              disabled={value.remindEnd == null}
              value={value.remindEnd ?? ""}
              onChange={(e) =>
                set({
                  remindEnd: Math.max(1, Math.min(1440, Number(e.target.value) || 1)),
                })
              }
              onKeyDown={(e) => e.stopPropagation()}
            />
            <span className="todo-unit">{t("tf.minutesBefore")}</span>
          </span>
        </div>
      </div>
    </div>
  );
}
