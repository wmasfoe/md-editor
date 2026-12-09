/**
 * @file theme-host-fallbacks.test.ts
 * @description 「共享令牌契约 → 内置主题 → 宿主根兜底」三向一致性（缺令牌降级契约）。
 *
 * ## 为什么需要这条断言
 *
 * `packages/app-ui` 的共享样式（`src/components/**` 与 `styles/tailwind-sources.css`）里
 * 所有 `var(--theme-*)` 引用**都不带 fallback**，例如：
 *
 * - `settings-styles.ts`：`bg-[var(--theme-card-bg)]` + `0_0_0_0.5px_var(--theme-hairline)`
 *   → 主题未定义时卡片背景透明、0.5px 发丝外环整条消失；
 * - `tailwind-sources.css`：`.ink-glass-surface` / `.ink-hairline-divider`
 *   → 浮层背景与分隔线直接塌陷。
 *
 * 而 `apps/web` 与 `apps/utools` 也用 `SettingsShell` 与同一份 `tailwind-sources.css`，
 * 它们的 `:root` 兜底若缺令牌，首屏（主题 CSS 注入前）与「用户自定义主题未定义该令牌」时
 * 就会退化到透明。既有两处登记表覆盖不到这个缺口：
 *
 * - `packages/editor/src/styles/theme-variables.ts` 的 `THEME_VARIABLES` 只与**渲染器 CSS**
 *   （`EDITOR_STYLE_CSS`）做双向断言，`--theme-card-bg` 这类只服务宿主 UI 的令牌进去会被
 *   「无死条目」判为未使用；
 * - `tests/built-in-themes.test.ts` 的 `REQUIRED_THEME_TOKENS` 只断言「每个内置主题都声明了
 *   清单里的令牌」，既不校验共享样式的实际消费，也不校验宿主 `:root` 兜底。
 *
 * 本套断言以 `src/themes/theme-shared-tokens.ts` 的 `SHARED_THEME_TOKENS` 为唯一契约源，
 * 消费方从共享样式源码实时提取、声明方从内置主题 CSS 与各 app 的 `:root` 块实时提取，
 * 任一侧漂移都会失败；断言数量全部由契约长度与宿主/主题数量推导，新增令牌不需要改字面量。
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  BUILT_IN_DARK_THEME_OPTIONS,
  BUILT_IN_LIGHT_THEME_OPTIONS,
  builtInThemeCss,
  type BuiltInThemeId,
} from "../src/themes/built-in-themes";
import { SHARED_THEME_TOKENS } from "../src/themes/theme-shared-tokens";

const APP_UI_ROOT = fileURLToPath(new URL("..", import.meta.url));
const REPO_ROOT = fileURLToPath(new URL("../../..", import.meta.url));

/** 共享样式的唯一材质层：所有 app 都 `@import` 它。 */
const SHARED_STYLE_LAYER = join(APP_UI_ROOT, "styles/tailwind-sources.css");

/**
 * 主题定义目录：这些文件是令牌的**声明方**而非消费方。
 *
 * 里面的 `var(--theme-primary)` 只出现在 `--theme-primary-fill: var(--theme-primary)`
 * 这类令牌别名上，把它算作「消费点」会让断言把声明面和生产面混在一起。
 */
const THEME_SOURCE_DIR = join(APP_UI_ROOT, "src/themes") + "/";

/** 需要校验根兜底的宿主（三者都消费 `packages/app-ui` 共享样式）。 */
const HOSTS = [
  { id: "web", stylesPath: join(REPO_ROOT, "apps/web/src/styles.css") },
  { id: "utools", stylesPath: join(REPO_ROOT, "apps/utools/src/styles.css") },
  { id: "desktop", stylesPath: join(REPO_ROOT, "apps/desktop/src/styles.css") },
] as const;

const ALL_THEME_IDS: readonly BuiltInThemeId[] = [
  ...BUILT_IN_LIGHT_THEME_OPTIONS.map((option) => option.id),
  ...BUILT_IN_DARK_THEME_OPTIONS.map((option) => option.id),
];

/** 一个 `:root` 声明块的解析结果。 */
interface RootBlock {
  /** 选择器路径（含外层 `@media`），用于区分亮/暗与定位失败信息。 */
  readonly path: string;
  readonly isDark: boolean;
  /** 块内声明的令牌 → 原始值（去首尾空白）。 */
  readonly tokens: Map<string, string>;
}

const THEME_VAR_DECLARATION = /(--theme-[a-z0-9-]+)\s*:\s*([^;]+);/gu;
const FALLBACK_FREE_REFERENCE = /var\(\s*(--theme-[a-z0-9-]+)\s*\)/gu;

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//gu, "");
}

/**
 * 解析样式表里所有 `:root`（含 `html:root`）声明块。
 *
 * 只处理声明块：`:root` 的 `{}` 内部不再嵌套规则，因此「下一个 `}`」即块尾，
 * 不需要完整 CSS 解析器。外层 `@media` 通过花括号栈还原成选择器路径。
 */
function parseRootBlocks(css: string): RootBlock[] {
  const clean = stripComments(css);
  const blocks: RootBlock[] = [];
  const stack: string[] = [];
  let selectorStart = 0;

  for (let index = 0; index < clean.length; index += 1) {
    const char = clean[index];
    if (char === "{") {
      const selector = clean.slice(selectorStart, index).trim();
      stack.push(selector);
      selectorStart = index + 1;

      if (/:root\b/u.test(selector)) {
        const end = clean.indexOf("}", index + 1);
        const body = clean.slice(index + 1, end < 0 ? clean.length : end);
        const path = stack.join(" ▸ ");
        blocks.push({
          path,
          isDark: /prefers-color-scheme:\s*dark/iu.test(path) || /^:root\.dark$/u.test(selector),
          tokens: new Map(
            [...body.matchAll(THEME_VAR_DECLARATION)].map((match) => [
              match[1] ?? "",
              (match[2] ?? "").trim(),
            ]),
          ),
        });
      }
    } else if (char === "}") {
      stack.pop();
      selectorStart = index + 1;
    }
  }

  return blocks;
}

/** 递归列出目录下的样式/组件源码（跳过 `node_modules` 与主题定义目录）。 */
function listStyleSources(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules") {
      continue;
    }
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listStyleSources(full));
      continue;
    }
    if (!/\.(?:css|ts|tsx)$/u.test(entry.name) || full.startsWith(THEME_SOURCE_DIR)) {
      continue;
    }
    out.push(full);
  }
  return out;
}

/** 共享样式里所有**不带 fallback** 的 `--theme-*` 引用 → 引用它的文件列表。 */
function collectFallbackFreeReferences(): Map<string, string[]> {
  const references = new Map<string, Set<string>>();
  const files = [...listStyleSources(join(APP_UI_ROOT, "src")), SHARED_STYLE_LAYER];

  for (const file of files) {
    const css = readFileSync(file, "utf8");
    for (const match of css.matchAll(FALLBACK_FREE_REFERENCE)) {
      const token = match[1];
      if (!token) {
        continue;
      }
      const entry = references.get(token) ?? new Set<string>();
      entry.add(file.replace(`${APP_UI_ROOT}/`, ""));
      references.set(token, entry);
    }
  }

  return new Map(
    [...references].map(([token, referencedBy]) => [token, [...referencedBy].toSorted()]),
  );
}

const SHARED_STYLE_REFERENCES = collectFallbackFreeReferences();
const SHARED_STYLE_TOKENS = [...SHARED_STYLE_REFERENCES.keys()].toSorted();
const CONTRACT_TOKENS = SHARED_THEME_TOKENS.map((spec) => spec.name);

/** 从颜色值里取 alpha（hex / rgb() / rgba()）；非颜色值返回 `null`。 */
function colorAlpha(value: string): number | null {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/iu.exec(value.trim());
  if (hex) {
    return hex[1]?.length === 8 ? Number.parseInt(hex[1].slice(6), 16) / 255 : 1;
  }
  const rgb = /^rgba?\(([^)]+)\)$/iu.exec(value.trim());
  if (!rgb) {
    return null;
  }
  const parts = (rgb[1] ?? "").split(",").map((part) => Number.parseFloat(part.trim()));
  return parts.length >= 4 ? (parts[3] ?? 1) : 1;
}

/**
 * 兜底值必须「看得见」：不允许透明、不允许 `none`/`unset`/空值。
 *
 * 这正是本契约要修的缺陷形态——令牌缺失时 `background: var(--theme-card-bg)` 会退化为
 * 透明，`box-shadow: 0 0 0 0.5px var(--theme-hairline)` 会整条失效。
 */
function invisibleReason(value: string | undefined): string | null {
  if (value === undefined) {
    return "未声明";
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return "值为空";
  }
  if (/^(?:none|unset|initial|inherit|transparent)$/iu.test(trimmed)) {
    return `不可见值 ${trimmed}`;
  }
  if (/transparent/iu.test(trimmed)) {
    return `值里含 transparent：${trimmed}`;
  }
  const alpha = colorAlpha(trimmed);
  if (alpha !== null && alpha <= 0) {
    return `alpha 为 0：${trimmed}`;
  }
  return null;
}

describe("共享令牌契约（src/themes/theme-shared-tokens.ts）", () => {
  it("清单非空、无重名、且每条都带 --theme- 前缀", () => {
    expect(SHARED_THEME_TOKENS.length).toBeGreaterThan(0);
    expect(new Set(CONTRACT_TOKENS).size).toBe(CONTRACT_TOKENS.length);
    expect(CONTRACT_TOKENS.filter((name) => !name.startsWith("--theme-"))).toEqual([]);
  });

  it("共享样式的每个 fallback-free 引用都已登记进契约", () => {
    // 这是「共享样式用到而登记表缺」的方向；同时保证下面的比对不空转。
    expect(SHARED_STYLE_TOKENS.length).toBeGreaterThan(0);
    const unregistered = SHARED_STYLE_TOKENS.filter((token) => !CONTRACT_TOKENS.includes(token));
    expect(unregistered, "共享样式引用了未登记到 SHARED_THEME_TOKENS 的令牌").toEqual([]);
  });

  it("契约里没有死条目（每条都被共享样式实际引用）", () => {
    const unused = CONTRACT_TOKENS.filter((token) => !SHARED_STYLE_REFERENCES.has(token));
    expect(unused, "SHARED_THEME_TOKENS 里存在无人消费的令牌").toEqual([]);
  });
});

describe("宿主根兜底：缺令牌时共享组件不得透明/塌陷", () => {
  for (const host of HOSTS) {
    const blocks = parseRootBlocks(readFileSync(host.stylesPath, "utf8"));
    const light = new Set(
      blocks.filter((block) => !block.isDark).flatMap((block) => [...block.tokens.keys()]),
    );
    const dark = new Set(
      blocks.filter((block) => block.isDark).flatMap((block) => [...block.tokens.keys()]),
    );

    it(`${host.id} 亮色兜底覆盖契约里的全部令牌`, () => {
      const missing = CONTRACT_TOKENS.filter((token) => !light.has(token));
      expect(missing, `${host.id} 的 :root 缺少这些令牌的兜底值`).toEqual([]);
    });

    it(`${host.id} 暗色兜底覆盖契约里的全部令牌`, () => {
      const missing = CONTRACT_TOKENS.filter((token) => !dark.has(token));
      expect(missing, `${host.id} 的暗色块缺少这些令牌的兜底值`).toEqual([]);
    });

    it(`${host.id} 的兜底值都不是透明/空值`, () => {
      // 降级覆盖块（`prefers-reduced-transparency`）故意把 `--theme-glass-blur` 关成 `none`，
      // 那是「关掉磨砂」的合法降级动作，不参与「值必须可见」的断言。
      const primaryBlocks = blocks.filter(
        (block) => !/prefers-reduced-transparency/iu.test(block.path),
      );
      const invisible = primaryBlocks.flatMap((block) =>
        [...block.tokens]
          .filter(([token]) => CONTRACT_TOKENS.includes(token))
          .map(([token, value]) => ({ token, reason: invisibleReason(value) }))
          .filter((entry) => entry.reason !== null)
          .map((entry) => `${block.path} → ${entry.token}: ${entry.reason}`),
      );
      expect(invisible).toEqual([]);
    });
  }
});

describe("内置主题：契约里的每个令牌都必须被声明", () => {
  for (const themeId of ALL_THEME_IDS) {
    it(`${themeId} 声明了契约里的每个令牌`, () => {
      const declared = new Set(
        [...stripComments(builtInThemeCss(themeId)).matchAll(THEME_VAR_DECLARATION)].map(
          (match) => match[1] ?? "",
        ),
      );
      const missing = CONTRACT_TOKENS.filter((token) => !declared.has(token));
      expect(missing, `${themeId} 缺少共享样式消费的令牌（切换主题会出现样式断层）`).toEqual([]);
    });
  }
});
