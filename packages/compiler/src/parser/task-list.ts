import { Tokenizer, type Tokens } from "marked";
import type { StaticToken } from "../tokens/types.ts";

/**
 * GFM 任务列表项（§5.3）的空项识别与修复。
 *
 * 规范以「列表项首段开头的标记 + 紧随空白」判定任务项，正文为空同样成立
 * （<https://github.github.com/gfm/#task-list-items-extension->）。marked 默认的
 * `listIsTask` 是 `/^\[[ xX]\] +\S/`，额外要求分隔空白之后还有一个非空白字符，
 * 于是**空任务项**（编辑器按 Enter 续出的 `- [ ] `、`- [x]\t`）永远不会被识别，
 * 标记退化成正文 `<li>[ ]</li>`，而参考实现（cmark-gfm）导出的是禁用 checkbox。
 *
 * 本模块只在**当前词法器实例**范围内放宽这两条任务项规则，并修复两处 marked 的
 * 结构残留，不改写共享规则对象、不复制 list 算法。
 */

/**
 * 任务项识别：标记 + 至少一个行内空白。
 *
 * 没有分隔空白的裸 `[ ]` / `[x]`（标记后直接行尾、全角空格、`&nbsp;`）仍不是任务项，
 * 保持既有字面行为。
 */
const TASK_ITEM_PATTERN = /^\[[ xX]\][ \t]/;

/**
 * 与 `TASK_ITEM_PATTERN` 配套的标记剔除规则。
 *
 * marked 用 `listReplaceTask` 从 `item.text` / 首段 raw 里去掉标记。默认规则要求标记后
 * 至少一个空格，空任务项（标记后直接行尾）剥不干净，会残留一个 `[ ]` 文本节点。
 * 这里额外允许「标记后即行尾」，只消耗作为前缀的任务标志本身，不碰其后正文。
 */
const TASK_ITEM_MARKER_PATTERN = /^\[[ xX]\](?:[ \t]+|$)/;

/** 任务项标记本身（不含正文），用于确认被 trim 掉分隔空白的就是标记。 */
const TASK_MARKER_ONLY = /^\[[ xX]\]$/;

/** `src` 在 `list.raw` 之后只剩行内空白并到达行尾：说明被 trim 掉的是最末行的尾分隔空白。 */
const TRAILING_SEPARATOR_TO_EOL = /^[ \t]+(?:\n|$)/;

/** marked 默认的 list 块级词法实现（任务项识别就在它内部完成）。 */
const defaultList = Tokenizer.prototype.list;

/**
 * 在**当前词法器实例**范围内放宽任务项识别，不污染共享规则对象。
 *
 * marked 的 `tokenizer.rules.other` 在所有 Marked 实例之间是**同一个对象**，直接改写字段会
 * 影响其它 lexer（含编辑器侧解析）。这里改为给本实例临时换上一个浅拷贝的 `rules`：
 * 只替换 `other` 中的两条任务项规则，其余（block / inline / 其它 other 规则）全部沿用默认引用。
 *
 * 保证：
 * - 共享 `other` 对象的字段不被写入；
 * - 用 `finally` 还原，即使默认 list 抛异常也不会把临时规则留在实例上；
 * - 连续调用、嵌套列表与多 lexer 交替调用互不影响（每次都重新取当前 `rules` 做浅拷贝）。
 */
export function withRelaxedTaskRules<T>(tokenizer: Tokenizer, run: () => T): T {
  const ownRules = Object.getOwnPropertyDescriptor(tokenizer, "rules");
  const baseRules = tokenizer.rules;
  Object.defineProperty(tokenizer, "rules", {
    value: {
      ...baseRules,
      other: {
        ...baseRules.other,
        listIsTask: TASK_ITEM_PATTERN,
        listReplaceTask: TASK_ITEM_MARKER_PATTERN,
      },
    },
    configurable: true,
    writable: true,
    enumerable: true,
  });
  try {
    return run();
  } finally {
    if (ownRules) {
      Object.defineProperty(tokenizer, "rules", ownRules);
    } else {
      delete (tokenizer as { rules?: unknown }).rules;
    }
  }
}

/**
 * 嵌套列表的空任务项：分隔空白在进入内层 list 词法器之前已被 trim 掉。
 *
 * 证据只来自**本次局部 list 调用**：
 * - `src` 在 `list.raw` 之后只剩行内空白并到达行尾，说明被 trim 掉的正是最末行的尾分隔空白；
 * - 从本层末项沿已解析的最后子列表逐层下沉，得到同一源行上的唯一末项；
 * - 该末项 raw 与本层 `list.raw` 的末行相符（尾部标记与原行一致）。
 *
 * 三条同时成立才恢复 `task` / `checked` 并清空已被 trim 的正文。
 * 不按文本值搜索、不全局扫描、不做跨层坐标传递。
 */
export function restoreTrimmedNestedTask(list: Tokens.List, src: string): void {
  if (!TRAILING_SEPARATOR_TO_EOL.test(src.slice(list.raw.length))) return;

  const lastRawLine = list.raw.slice(list.raw.lastIndexOf("\n") + 1);
  let item: Tokens.ListItem | undefined = list.items[list.items.length - 1];
  // 沿「最后一个子列表」下沉到同一源行的最深末项。
  for (;;) {
    if (!item) return;
    const children = item.tokens ?? [];
    const tail = children[children.length - 1];
    if (tail && tail.type === "list") {
      const nested = tail as Tokens.List;
      item = nested.items[nested.items.length - 1];
      continue;
    }
    break;
  }

  // 已识别为任务项，或 raw 尾部标记与本层末行不符，则不处理。
  if (item.task) return;
  if (!lastRawLine.trimEnd().endsWith(item.raw.trimEnd())) return;

  const marker = item.text.trim();
  if (!TASK_MARKER_ONLY.test(marker)) return;

  item.task = true;
  item.checked = marker !== "[ ]";
  item.text = "";
  item.tokens = [];
}

/**
 * 空任务项在 marked 里会留下一个陈旧的行内标记节点。
 *
 * 标记被 `listReplaceTask` 从 raw/text 剔除后 `item.text` 为空串，但 marked 的
 * `inlineQueue` 在剔除前已入队过 `[ ]` / `[x]`，于是子节点里残留一个标记文本，
 * 渲染成 `checkbox` 后面多一个 `[ ]`（紧凑与宽松列表都如此）。
 *
 * 以权威的 `item.text` 判定：任务项去掉标记后没有可见正文时，`<li>` 里只应有受控
 * checkbox。不能按字面剥前缀——正文里合法的第二个 `[x]` 会让 `text` 非空，不受影响。
 */
export function hasNoVisibleItemBody(item: Tokens.ListItem): boolean {
  return Boolean(item.task) && item.text.trim() === "";
}

/**
 * 构建列表项的语义子节点。
 *
 * 空任务项（去掉标记后无可见正文）直接把 `tokens` 置为空数组，表示「结构层已确认
 * 该列表项没有可见内容」——渲染层据此只输出受控 checkbox，不会再把 marked 残留的
 * 陈旧标记节点渲染成正文。其余情况沿用传入的转换函数。
 */
export function buildListItemTokens(
  item: Tokens.ListItem,
  convert: (tokens: Tokens.ListItem["tokens"]) => StaticToken[] | undefined,
): StaticToken[] | undefined {
  if (hasNoVisibleItemBody(item)) return [];
  return convert(item.tokens);
}

/**
 * 供 `marked.use({ tokenizer })` 使用的 list 词法覆盖。
 *
 * 沿用 marked 默认实现，只在本实例范围内放宽任务项规则，并对嵌套层做局部证据修复。
 * 调用方无需再关心规则替换与还原细节。
 */
export const relaxedTaskListTokenizer = {
  list(this: Tokenizer, src: string): Tokens.List | undefined {
    return withRelaxedTaskRules(this, () => {
      const token = defaultList.call(this, src);
      // 嵌套层：分隔空白在本层 src 里已被 trim 掉，只靠局部证据补回末项。
      if (token) restoreTrimmedNestedTask(token, src);
      return token;
    });
  },
};
