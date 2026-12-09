/**
 * @fileoverview 跨端统一的设置项数值步进控件 (Settings Number Field)
 *
 * 用于"范围明确、需要频繁微调"的偏好项（当前唯一消费者是编辑区字号）：
 * 中间是可键入的数字输入框，左右两侧是每次一步的减/加按钮。
 *
 * 设计约束（对应设置页字号验收）：
 * - 键入过程保留本地文本草稿：允许中途为空或越界，不把 `NaN` / 越界值写回设置草稿；
 * - 失焦 / Enter / 点击字段外部提交：夹取到 [min, max] 并回落步进栅格；空值与非法值回退到最近一次有效值；
 * - Esc 不归本控件处理：设置窗口/弹窗的 Esc 语义是关闭界面（保留用户其它未保存改动的既有行为）；
 * - 减/加按钮按"最近一次有效值"步进，到达边界即禁用，避免按钮与输入草稿互相污染；
 * - 对外只暴露合法 `number`，因此保存流程永远读不到临时草稿值。
 */

import { useCallback, useEffect, useId, useRef, useState } from "react";
import {
  settingsNumberInputClassName,
  settingsNumberUnitClassName,
  settingsStepperButtonClassName,
  settingsStepperGroupClassName,
} from "./settings-styles";

export interface SettingsNumberFieldProps {
  /** 当前已提交的数值（受控） */
  readonly value: number;
  /** 允许的最小值（含） */
  readonly min: number;
  /** 允许的最大值（含） */
  readonly max: number;
  /** 每次步进的增量，默认 1 */
  readonly step?: number;
  /** 单位后缀，仅视觉展示（不参与输入值，如 px） */
  readonly unit?: string;
  /** 输入框与可见标签共用的可访问名称（如「字号」） */
  readonly label: string;
  /** 减按钮的可访问名称（如「减小字号」） */
  readonly decreaseLabel: string;
  /** 加按钮的可访问名称（如「增大字号」） */
  readonly increaseLabel: string;
  /** 可见 `<label htmlFor>` 关联的输入框 id；不传则自动生成 */
  readonly inputId?: string;
  /** 关联的辅助说明元素 id */
  readonly describedBy?: string;
  /** 提交合法数值时触发（只在值真的变化时调用） */
  readonly onChange: (value: number) => void;
}

/**
 * 解析输入框文本草稿：空串与非法数字返回 null，其余返回有限数值。
 */
export function parseNumericDraft(text: string): number | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * 把任意数值对齐到步进栅格并夹取到 [min, max]。
 *
 * 对齐以 `min` 为原点（13 + n × step），保证 13..22、step=1 这类区间不会出现半格值；
 * 非有限输入回退到 `min`，让调用方永远拿到可保存的合法值。
 */
export function clampStepperValue(raw: number, min: number, max: number, step = 1): number {
  if (!Number.isFinite(raw)) return min;
  const safeStep = Number.isFinite(step) && step > 0 ? step : 1;
  const aligned = min + Math.round((raw - min) / safeStep) * safeStep;
  return Math.min(Math.max(aligned, min), max);
}

export function SettingsNumberField({
  value,
  min,
  max,
  step = 1,
  unit,
  label,
  decreaseLabel,
  increaseLabel,
  inputId,
  describedBy,
  onChange,
}: SettingsNumberFieldProps) {
  const autoId = useId();
  const resolvedInputId = inputId ?? `settings-number-${autoId}`;
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [draft, setDraft] = useState(() => String(value));
  const [isEditing, setIsEditing] = useState(false);
  // 提交回调里要读"最新草稿"，但 blur 事件里闭包可能拿到旧值，用 ref 兜底。
  const draftRef = useRef(draft);
  draftRef.current = draft;

  // 外部值变化（按钮步进、保存回填、跨窗口预览）只在非编辑态同步到输入框，
  // 否则会覆盖用户正在键入的文本。
  useEffect(() => {
    if (!isEditing) setDraft(String(value));
  }, [isEditing, value]);

  const commit = useCallback(
    (text: string) => {
      const parsed = parseNumericDraft(text);
      if (parsed === null) {
        // 空值 / 非法输入：回退到最近一次有效值，不写回设置。
        setDraft(String(value));
        return;
      }
      const next = clampStepperValue(parsed, min, max, step);
      setDraft(String(next));
      if (next !== value) onChange(next);
    },
    [max, min, onChange, step, value],
  );

  const stepBy = useCallback(
    (direction: -1 | 1) => {
      const next = clampStepperValue(value + direction * step, min, max, step);
      setDraft(String(next));
      if (next !== value) onChange(next);
    },
    [max, min, onChange, step, value],
  );

  const handleDraftChange = useCallback(
    (text: string) => {
      setDraft(text);
      const parsed = parseNumericDraft(text);
      if (parsed === null) return;
      // 只在键入值已是区间内的整数时实时写回设置草稿（即时预览）；
      // 越界/小数留到提交时夹取，避免预览随半成品输入乱跳。
      if (parsed >= min && parsed <= max && Number.isInteger(parsed)) onChange(parsed);
    },
    [max, min, onChange],
  );

  // WKWebView/Safari 点击按钮不保证让输入框失焦，只挂 blur 会让「输入越界值 → 直接点保存」
  // 跳过夹取。这里在字段外部的 pointerdown 阶段先提交草稿（早于点击）：
  // 保存按钮读到的是夹取后的值，Chromium 与 WebKit 行为一致。
  useEffect(() => {
    if (!isEditing) return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (containerRef.current && target instanceof Node && containerRef.current.contains(target)) {
        return;
      }
      commit(draftRef.current);
      setIsEditing(false);
    };
    document.addEventListener("pointerdown", handlePointerDown, true);
    return () => document.removeEventListener("pointerdown", handlePointerDown, true);
  }, [commit, isEditing]);

  return (
    <div ref={containerRef} className={settingsStepperGroupClassName}>
      <button
        type="button"
        className={settingsStepperButtonClassName}
        aria-label={decreaseLabel}
        title={decreaseLabel}
        disabled={value <= min}
        // 保持输入框焦点：避免点击按钮时先触发一次 blur 提交，把草稿夹取两次。
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => stepBy(-1)}
      >
        <span aria-hidden="true">−</span>
      </button>
      <input
        id={resolvedInputId}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        spellCheck={false}
        role="spinbutton"
        aria-label={label}
        aria-valuenow={value}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuetext={unit ? `${value} ${unit}` : String(value)}
        aria-describedby={describedBy}
        className={settingsNumberInputClassName}
        value={draft}
        onFocus={() => setIsEditing(true)}
        onChange={(event) => handleDraftChange(event.target.value)}
        onBlur={() => {
          setIsEditing(false);
          commit(draftRef.current);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            commit(draftRef.current);
            return;
          }
          // Esc 留给设置窗口/弹窗的关闭语义（见文件头注释），本控件不拦截。
          if (event.key === "ArrowUp") {
            event.preventDefault();
            stepBy(1);
            return;
          }
          if (event.key === "ArrowDown") {
            event.preventDefault();
            stepBy(-1);
          }
        }}
      />
      {unit ? (
        <span aria-hidden="true" className={settingsNumberUnitClassName}>
          {unit}
        </span>
      ) : null}
      <button
        type="button"
        className={settingsStepperButtonClassName}
        aria-label={increaseLabel}
        title={increaseLabel}
        disabled={value >= max}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => stepBy(1)}
      >
        <span aria-hidden="true">+</span>
      </button>
    </div>
  );
}
