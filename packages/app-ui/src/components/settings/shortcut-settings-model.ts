/**
 * @fileoverview 快捷键设置的分组、默认展开与搜索匹配模型。
 *
 * 三端（Desktop / Web / uTools）共用同一套四类唯一归类：
 * - 文档与视图（查找、替换、设置、视图、文件与文档规范检查）
 * - 文本格式（加粗、斜体、删除线、行内代码、高亮）
 * - 段落与插入（标题、段落、列表、引用、代码块、表格、MDX 与块操作）
 * - AI 与听写
 *
 * 空组由调用方隐藏。默认展开规则按整页实际展示的快捷键总数判断：
 * `≤12` 条时全部组展开；否则只展开首个非空组。搜索期间只渲染命中的组并展开它们，
 * 清空搜索后回到搜索前的展开状态（展开状态不在本模型内持久化）。
 */

export type ShortcutGroupId = "documents" | "format" | "blocks" | "ai";

export const SHORTCUT_GROUP_ORDER: readonly ShortcutGroupId[] = [
  "documents",
  "format",
  "blocks",
  "ai",
];

export interface ShortcutItemData {
  readonly id: string;
  readonly commandId?: string;
  readonly label: string;
  readonly key: string;
  readonly defaultKey?: string;
  /** 显式归类；缺省由 `resolveShortcutGroup` 按 commandId/id 唯一推导。 */
  readonly group?: ShortcutGroupId;
  /** 额外搜索关键词（可选，例如英文别名）。 */
  readonly keywords?: readonly string[];
}

const FORMAT_IDS = new Set([
  "format.bold",
  "format.italic",
  "format.strikethrough",
  "format.inlineCode",
  "format.highlight",
]);

/**
 * 唯一归类：每条快捷键只会得到四个分组中的一个。
 *
 * 先看显式 `group`，再按 commandId 推导；无法识别的托管命令归入「文档与视图」，
 * 避免出现只存在于 UI 之外、用户搜索不到的空洞条目。
 */
export function resolveShortcutGroup(
  shortcut: Pick<ShortcutItemData, "id" | "commandId" | "group">,
): ShortcutGroupId {
  if (shortcut.group) return shortcut.group;
  const id = shortcut.commandId ?? shortcut.id;

  if (id.startsWith("ai.") || id.startsWith("dictation.")) return "ai";
  if (FORMAT_IDS.has(id)) return "format";
  if (id.startsWith("format.")) return "blocks";
  if (id.startsWith("block.") || id.startsWith("table.") || id.startsWith("mdx.")) {
    return "blocks";
  }
  if (
    id.startsWith("editor.") ||
    id.startsWith("view.") ||
    id.startsWith("settings.") ||
    id.startsWith("file.") ||
    id.startsWith("lint.")
  ) {
    return "documents";
  }
  return "documents";
}

/** 整页实际展示条数 ≤12 时全部展开；否则只展开首个非空组。 */
export const SHORTCUT_AUTO_EXPAND_THRESHOLD = 12;

export function computeDefaultExpandedGroups(
  groups: readonly ShortcutGroupData[],
  totalCount: number,
): Readonly<Record<string, boolean>> {
  const expanded: Record<string, boolean> = {};
  if (groups.length === 0) return expanded;
  if (totalCount <= SHORTCUT_AUTO_EXPAND_THRESHOLD) {
    for (const group of groups) expanded[group.id] = true;
    return expanded;
  }
  expanded[groups[0]!.id] = true;
  return expanded;
}

export interface ShortcutGroupData<T extends ShortcutItemData = ShortcutItemData> {
  readonly id: ShortcutGroupId;
  readonly items: readonly T[];
}

/** 按固定分组顺序聚合，并丢弃空组。 */
export function buildShortcutGroups<T extends ShortcutItemData>(
  shortcuts: readonly T[],
): readonly ShortcutGroupData<T>[] {
  const buckets = new Map<ShortcutGroupId, T[]>();
  for (const shortcut of shortcuts) {
    const group = resolveShortcutGroup(shortcut);
    const bucket = buckets.get(group);
    if (bucket) bucket.push(shortcut);
    else buckets.set(group, [shortcut]);
  }
  return SHORTCUT_GROUP_ORDER.flatMap((id) => {
    const items = buckets.get(id);
    return items && items.length > 0 ? [{ id, items }] : [];
  });
}

const MODIFIER_ALIASES: Readonly<Record<string, string>> = {
  "⌘": "cmd",
  command: "cmd",
  cmd: "cmd",
  meta: "cmd",
  super: "cmd",
  "⌃": "ctrl",
  control: "ctrl",
  ctrl: "ctrl",
  "⌥": "alt",
  option: "alt",
  opt: "alt",
  alt: "alt",
  "⇧": "shift",
  shift: "shift",
  win: "win",
  "⊞": "win",
  mod: "mod",
};

const KEY_ALIASES: Readonly<Record<string, string>> = {
  esc: "escape",
  escape: "escape",
  "↵": "enter",
  enter: "enter",
  return: "enter",
  "⇥": "tab",
  tab: "tab",
  "⌫": "backspace",
  backspace: "backspace",
  "⌦": "delete",
  delete: "delete",
  del: "delete",
  "↑": "arrowup",
  arrowup: "arrowup",
  up: "arrowup",
  "↓": "arrowdown",
  arrowdown: "arrowdown",
  down: "arrowdown",
  "←": "arrowleft",
  arrowleft: "arrowleft",
  left: "arrowleft",
  "→": "arrowright",
  arrowright: "arrowright",
  right: "arrowright",
  spacebar: "space",
  space: "space",
};

const SYMBOL_SPACING: readonly (readonly [RegExp, string])[] = [
  [/⌘/gu, " cmd "],
  [/⌃/gu, " ctrl "],
  [/⌥/gu, " alt "],
  [/⇧/gu, " shift "],
  [/⌫/gu, " backspace "],
  [/⌦/gu, " delete "],
  [/↵/gu, " enter "],
  [/⇥/gu, " tab "],
  [/↑/gu, " arrowup "],
  [/↓/gu, " arrowdown "],
  [/←/gu, " arrowleft "],
  [/→/gu, " arrowright "],
];

const PUNCTUATION_KEY_LAST = /[^\p{L}\p{N}\s]/u;
const CHORD_SEPARATOR = /[\s+\-|/]+/u;

/**
 * 把键位文本拆成规范化 token（修饰键规范为 cmd/ctrl/alt/shift，主键保留小写别名）。
 *
 * 主键可能是逗号、减号、加号、竖线、斜杠等标点（例如 `Mod-,` / `Command+,` / `Mod--` /
 * `Mod-+` / `Mod-|`），不能把这些字符一律当分隔符。因此先提取末尾标点主键，再拆前缀。
 */
export function tokenizeShortcutKey(raw: string): readonly string[] {
  let text = raw.trim().toLowerCase();
  if (!text) return [];
  // "⌘ / Ctrl + J" 这类跨平台写法：只把两侧有空格的 " / " 当备选分隔符，保留主键 "/" 本身。
  text = text.replace(/\s+\/\s+/gu, " ");
  for (const [pattern, replacement] of SYMBOL_SPACING) {
    text = text.replace(pattern, replacement);
  }
  text = text.replace(/\s+/gu, " ").trim();
  if (!text) return [];

  const rawTokens: string[] = [];
  const lastChar = text.at(-1)!;
  if (text.length === 1) {
    rawTokens.push(text);
  } else if (PUNCTUATION_KEY_LAST.test(lastChar)) {
    const prefix = text.slice(0, -1).trim();
    if (prefix) {
      rawTokens.push(...prefix.split(CHORD_SEPARATOR).filter(Boolean));
    }
    rawTokens.push(lastChar);
  } else {
    rawTokens.push(...text.split(CHORD_SEPARATOR).filter(Boolean));
  }

  const tokens: string[] = [];
  for (const token of rawTokens) {
    const normalized = MODIFIER_ALIASES[token] ?? KEY_ALIASES[token] ?? token;
    if (!tokens.includes(normalized)) tokens.push(normalized);
  }
  return tokens;
}

/** 去掉分隔符的紧凑形式，用于支持 `shiftb` / `cmdb` 这类无分隔符输入。 */
function compactShortcutKey(raw: string): string {
  return tokenizeShortcutKey(raw).join("");
}

function normalizeSearchText(value: string): string {
  return value.toLowerCase().replace(/\s+/gu, "");
}

/** 修饰键 token 等价：`Mod` 在展示上等价于平台主修饰键（⌘ / Ctrl）。 */
function shortcutTokenMatches(queryToken: string, keyTokens: readonly string[]): boolean {
  if (keyTokens.includes(queryToken)) return true;
  if (queryToken === "mod") {
    return keyTokens.includes("cmd") || keyTokens.includes("ctrl");
  }
  if (keyTokens.includes("mod")) {
    return queryToken === "cmd" || queryToken === "ctrl";
  }
  return false;
}

/**
 * 该快捷键是否命中搜索词：匹配功能文案、关键词与**当前展示的键位**（符号 / 按键名均可）。
 *
 * `currentKey` 传入面板里正在展示的草稿键（含未保存修改）；未传时退回 `shortcut.key`。
 * 不再把旧保存键或默认键当搜索目标，避免改成新组合后旧键仍误中一条显示新键位的行。
 */
export function shortcutMatchesQuery(
  shortcut: ShortcutItemData,
  displayedLabel: string,
  query: string,
  currentKey: string = shortcut.key,
): boolean {
  const trimmed = query.trim();
  if (!trimmed) return true;

  const labelHaystack = normalizeSearchText(
    [displayedLabel, shortcut.label, ...(shortcut.keywords ?? [])].join(" "),
  );
  const compactQuery = normalizeSearchText(trimmed);
  if (compactQuery && labelHaystack.includes(compactQuery)) return true;

  const queryTokens = tokenizeShortcutKey(trimmed);
  if (queryTokens.length === 0) return false;
  const queryCompact = queryTokens.join("");

  const keyTokens = tokenizeShortcutKey(currentKey);
  if (keyTokens.length === 0) return false;
  if (queryTokens.every((token) => shortcutTokenMatches(token, keyTokens))) return true;
  const keyCompact = compactShortcutKey(currentKey);
  if (queryCompact && keyCompact.includes(queryCompact)) return true;
  if (compactQuery && keyCompact.includes(compactQuery)) return true;
  return false;
}
