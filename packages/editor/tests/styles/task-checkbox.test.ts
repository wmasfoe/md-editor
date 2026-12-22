/**
 * @file task-checkbox.test.ts
 * @description WYSIWYG 任务复选框几何与视觉状态契约：
 * - 外层 span 固定尺寸/基线/命中区，视觉框与勾选符在绝对定位伪元素上；
 * - 按压缩放只作用于内部伪元素，不缩小外层命中区；
 * - checked 悬停不得回退为柔底，浅/深色都保持实心填充与勾选符对比。
 */
import { describe, expect, it } from "vitest";
import { coreEditorCss } from "../../src/styles/core-css.ts";

function ruleBody(css: string, selector: string): string {
  const start = css.indexOf(selector);
  if (start < 0) throw new Error(`缺少选择器：${selector}`);
  const open = css.indexOf("{", start);
  const close = css.indexOf("}", open);
  if (open < 0 || close < 0) throw new Error(`规则未闭合：${selector}`);
  return css.slice(open + 1, close);
}

const SCOPE = ".cm-md-editor.cm-editor.cm-md-editor--wysiwyg";
const CHECKBOX = `${SCOPE} .cm-md-task-checkbox`;

describe("WYSIWYG task checkbox geometry and hover states", () => {
  it("keeps the outer hit box fixed and moves visuals into an out-of-flow pseudo-element", () => {
    const base = ruleBody(coreEditorCss, `${CHECKBOX} {`);
    expect(base).toMatch(/position:\s*relative;/u);
    expect(base).toMatch(/display:\s*inline-block;/u);
    expect(base).toMatch(/box-sizing:\s*border-box;/u);
    expect(base).toMatch(/width:\s*0\.95em;/u);
    expect(base).toMatch(/height:\s*0\.95em;/u);
    expect(base).toMatch(/vertical-align:\s*-0\.08em;/u);
    expect(base).not.toMatch(/(?:^|\s)(?:border|background(?:-color)?):/u);

    const visual = ruleBody(coreEditorCss, `${CHECKBOX}::after {`);
    expect(visual).toMatch(/content:\s*"";/u);
    expect(visual).toMatch(/position:\s*absolute;/u);
    expect(visual).toMatch(/inset:\s*0;/u);
    expect(visual).toMatch(/box-sizing:\s*border-box;/u);
    expect(visual).toMatch(/pointer-events:\s*none;/u);
    expect(visual).toMatch(/border:\s*1px solid var\(--theme-checkbox-border/u);
    expect(visual).toMatch(/background-color:\s*var\(--theme-checkbox-bg/u);
  });

  it("scales only the inner pseudo-element while pressed", () => {
    expect(coreEditorCss).not.toMatch(new RegExp(`${CHECKBOX}:active\\s*\\{`, "u"));
    const activeInner = ruleBody(coreEditorCss, `${CHECKBOX}:active::after {`);
    expect(activeInner).toMatch(/transform:\s*scale\(0\.92\);/u);
  });

  it("keeps checked hover filled with a high-contrast check color in light and dark themes", () => {
    const hover = ruleBody(coreEditorCss, `${CHECKBOX}:hover::after {`);
    const checked = ruleBody(coreEditorCss, `${CHECKBOX}--checked {`);
    const checkedVisual = ruleBody(coreEditorCss, `${CHECKBOX}--checked::after {`);
    const checkedHover = ruleBody(coreEditorCss, `${CHECKBOX}--checked:hover::after {`);

    expect(hover).toMatch(/background-color:\s*var\(--theme-primary-soft/u);
    expect(checked).toMatch(/color:\s*var\(--theme-checkbox-check,\s*#ffffff\);/u);
    expect(checkedVisual).toMatch(
      /background-color:\s*var\(--theme-primary-fill,\s*var\(--theme-primary,\s*#6e1f2c\)\);/u,
    );
    expect(checkedVisual).toMatch(/border-color:\s*var\(--theme-primary,\s*#6e1f2c\);/u);
    expect(checkedVisual).toMatch(/content:\s*"\\2713";/u);
    expect(checkedHover).toMatch(
      /background-color:\s*var\(--theme-primary-fill,\s*var\(--theme-primary,\s*#6e1f2c\)\);/u,
    );
    expect(checkedHover).toMatch(/border-color:\s*var\(--theme-primary,\s*currentColor\);/u);

    // 规则顺序必须让 checked:hover 在 hover 之后生效，且伪元素为绝对定位。
    expect(coreEditorCss.indexOf(`${CHECKBOX}--checked:hover::after`)).toBeGreaterThan(
      coreEditorCss.indexOf(`${CHECKBOX}:hover::after`),
    );
    expect(coreEditorCss).toMatch(
      /@media \(prefers-reduced-motion: reduce\) \{[\s\S]*\.cm-md-task-checkbox:active::after \{\s*transform: none;/u,
    );
  });
});
