import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { officialMdxPlugins } from "@md-editor/mdx-plugins/metadata";
import { createBuiltInMdxRegistry } from "@md-editor/plugin-host/mdx";
import { describe, expect, it } from "vitest";
import {
  getSiteFeaturesCopy,
  resolveSiteFeaturesLocale,
  type SiteFeaturesCopy,
} from "../app/site-features/copy";
import {
  remapGrammarItemsAfterEdit,
  resolveGrammarDismissal,
  SHOWCASE_AI_FLOW_DATA,
} from "../app/site-features/showcase-ai-samples";
import {
  FOCUS_DETAIL_SAMPLE,
  getSampleFilename,
  getSampleMarkdown,
  MDX_SHOWCASE_SAMPLE,
  SHOWCASE_SAMPLES,
} from "../app/site-features/showcase-samples";
import {
  activeSuggestionItemIds,
  ShowcaseSuggestionTracker,
} from "../app/site-features/showcase-suggestion-tracker";
import {
  isElementOutOfView,
  localScrollProgress,
  stickyScrollProgress,
} from "../app/site-features/use-local-scroll";
import {
  MDX_WIPE_END,
  MDX_WIPE_START,
  resolveWipeDominantMode,
  resolveWipeState,
  wipeSplitFromProgress,
  WRITING_WIPE_END,
  WRITING_WIPE_START,
} from "../app/site-features/use-wipe-scroll";
import {
  findLineMatches,
  getDocLines,
  searchWorkspace,
  type WorkspaceSearchDoc,
} from "../app/site-features/workspace-search";

const moduleDir = new URL("../app/site-features/", import.meta.url);
const indexSource = readFileSync(new URL("index.tsx", moduleDir), "utf8");
const cssSource = readFileSync(new URL("site-features.css", moduleDir), "utf8");
const writingCss = readFileSync(new URL("writing-scroll.css", moduleDir), "utf8");
const wipeCss = readFileSync(new URL("wipe-live-editor.css", moduleDir), "utf8");
const moduleFiles = readdirSync(moduleDir).filter((name) => /\.(ts|tsx)$/.test(name));
const moduleSources = moduleFiles.map((name) => ({
  name,
  source: readFileSync(join(new URL(".", moduleDir).pathname, name), "utf8"),
}));

function applySampleEdit(
  markdown: string,
  item: { readonly from: number; readonly to: number; readonly text: string },
): string {
  return markdown.slice(0, item.from) + item.text + markdown.slice(item.to);
}

function expectEditorSamples(copy: SiteFeaturesCopy) {
  const { article } = copy;
  expect(article.title.length).toBeGreaterThan(0);
  expect(article.quote.length).toBeGreaterThan(0);
  expect(article.paragraph.length).toBeGreaterThan(0);
  expect(article.list.length).toBeGreaterThan(0);
}

describe("site-features locale contract", () => {
  it("maps zh-prefixed locales to Chinese and everything else to English", () => {
    expect(resolveSiteFeaturesLocale("zh")).toBe("zh");
    expect(resolveSiteFeaturesLocale("zh-CN")).toBe("zh");
    expect(resolveSiteFeaturesLocale("zh-Hant")).toBe("zh");
    expect(resolveSiteFeaturesLocale(" en-US ")).toBe("en");
    expect(resolveSiteFeaturesLocale("ja")).toBe("en");
    expect(resolveSiteFeaturesLocale("")).toBe("en");
  });

  it("exposes complete Chinese and English module copy without eyebrow or numbering", () => {
    const zh = getSiteFeaturesCopy("zh-CN");
    const en = getSiteFeaturesCopy("en-US");

    expect(zh.locale).toBe("zh");
    expect(en.locale).toBe("en");
    expect(zh.sections.features.title).toBe("写下 Markdown，看见排版。");
    expect(zh.sections.features.lead).toBe("保留 Markdown 的自由，也享受所见即所得的直观。");
    expect(en.sections.features.title).toBe("Write Markdown. See it typeset.");
    expect(zh.sections.details.items.map((item) => item.id)).toEqual([
      "search",
      "outline",
      "focus",
      "table",
    ]);
    expect(en.sections.details.items.map((item) => item.id)).toEqual([
      "search",
      "outline",
      "focus",
      "table",
    ]);
    expect(zh.sections.details.visuals.search.shortcut).toBe("⌘⇧F");
    expect(en.sections.details.visuals.search.shortcut).toBe("⌘⇧F");
    expect(zh.sections.ai.showcase.stageGrammar).toBe("病句与标点");
    expect(zh.sections.ai.showcase.stageContinuation).toBe("行内续写");

    expect(JSON.stringify(zh.sections.ai)).not.toMatch(/本地|云端|local|cloud/i);
    expect(JSON.stringify(en.sections.ai)).not.toMatch(/本地|云端|\blocal\b|\bcloud\b/i);
    expect(JSON.stringify(zh)).not.toContain("eyebrow");
    expect(JSON.stringify(en)).not.toContain("eyebrow");

    expectEditorSamples(zh);
    expectEditorSamples(en);
  });
});

describe("restored editor samples", () => {
  it("keeps the focus and craft samples on the morning theme without raw highlight markers", () => {
    const focus = SHOWCASE_SAMPLES.find((sample) => sample.id === "focus");
    const craft = SHOWCASE_SAMPLES.find((sample) => sample.id === "craft");
    expect(focus).toBeDefined();
    expect(craft).toBeDefined();
    expect(focus?.markdownZh).toContain("# 桌上的清晨");
    expect(focus?.markdownZh).toContain("试着点击此处，直接敲入你的文字，感受落笔生辉的质感...");
    expect(focus?.markdownZh).not.toContain("==");
    expect(focus?.markdownZh).not.toContain("静水流深");
    expect(focus?.markdownEn).toContain("# Morning on the Desk");
    expect(focus?.markdownEn).toContain(
      "Click anywhere here to type, edit, or craft your next thought...",
    );
    expect(focus?.markdownEn).not.toContain("==");
    expect(focus?.markdownEn).not.toContain("The Art of Quiet Writing");
    // 保留多段结构与默认搜索词，专注模式与搜索示例仍可工作。
    expect(focus?.markdownZh.split("\n\n").length).toBeGreaterThanOrEqual(4);
    expect(focus?.markdownEn.split("\n\n").length).toBeGreaterThanOrEqual(4);
    expect(focus?.markdownZh).toContain("文字");
    expect(focus?.markdownEn).toContain("words");
    expect(craft?.markdownZh).toContain("```ts");
    expect(craft?.markdownEn).toContain("```ts");
    for (const sample of SHOWCASE_SAMPLES) {
      expect(sample.markdownZh).not.toContain("==");
      expect(sample.markdownEn).not.toContain("==");
    }
  });

  it("contains the MDX Callout sample without local or cloud wording", () => {
    expect(MDX_SHOWCASE_SAMPLE.markdownZh).toContain('<Callout type="info"');
    expect(MDX_SHOWCASE_SAMPLE.markdownEn).toContain('<Callout type="info"');
    expect(MDX_SHOWCASE_SAMPLE.markdownZh).not.toMatch(/本地|云端/);
    expect(MDX_SHOWCASE_SAMPLE.markdownEn).not.toMatch(/\blocal\b|\bcloud\b/i);
  });

  it.each([
    [
      "zh",
      "架构手记",
      "写在文中",
      "正文、标题与组件都以纯文本形式留在磁盘里，切回源码时标签与属性依然完整可还原，换任何工具都能直接阅读。",
    ],
    [
      "en",
      "Architecture Notes",
      "Write in place",
      "Documents and components stay on disk as plain text, so every tag and prop stays recoverable.",
    ],
  ] as const)(
    "feeds the same localized %s Callout source to the registered renderer",
    (locale, heading, title, body) => {
      const source = getSampleMarkdown(MDX_SHOWCASE_SAMPLE, locale);
      const registry = createBuiltInMdxRegistry(officialMdxPlugins);
      const callout = registry.getByComponentName("Callout")?.component;

      expect(source).toContain(`# ${heading}\n`);
      expect(source).toContain(`<Callout type="info" title="${title}">\n${body}\n</Callout>`);
      expect(callout?.acceptsChildren).toBe(true);
      expect(callout?.props).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: "title", type: "string" }),
          expect.objectContaining({ name: "type", values: expect.arrayContaining(["info"]) }),
        ]),
      );
      const liveEditor = moduleSources.find(({ name }) => name === "site-live-editor.tsx");
      const wipeEditor = moduleSources.find(({ name }) => name === "wipe-live-editor.tsx");
      expect(liveEditor?.source).toContain("createBuiltInMdxRegistry(officialMdxPlugins)");
      expect(liveEditor?.source).toContain(
        "mdxComponents={mdxMode ? SITE_MDX_REGISTRY : undefined}",
      );
      expect(wipeEditor?.source).toContain(
        "mdxComponents={mdxMode ? SITE_MDX_REGISTRY : undefined}",
      );
    },
  );

  it("provides three focus paragraphs after the heading and quote in both languages", () => {
    expect(getSampleFilename(FOCUS_DETAIL_SAMPLE, "zh")).toBe("专注小练.md");
    expect(getSampleFilename(FOCUS_DETAIL_SAMPLE, "en")).toBe("focus-drill.md");
    for (const [locale, opening] of [
      ["zh", "只留下正在编辑的段落"],
      ["en", "Only the paragraph you are editing"],
    ] as const) {
      const [heading, quote, ...paragraphs] = getSampleMarkdown(FOCUS_DETAIL_SAMPLE, locale).split(
        "\n\n",
      );
      expect(heading).toMatch(/^# /u);
      expect(quote).toMatch(/^> /u);
      expect(paragraphs).toHaveLength(3);
      expect(paragraphs[0]).toContain(opening);
      expect(paragraphs.every((paragraph) => /^\p{L}[^\n]+$/u.test(paragraph))).toBe(true);
    }
  });
});

describe("AI showcase flow data and suggestion tracking", () => {
  it("contains valid sequential flow data for zh and en", () => {
    for (const lang of ["zh", "en"] as const) {
      const data = SHOWCASE_AI_FLOW_DATA[lang];
      expect(data.initialMarkdown.trim().length).toBeGreaterThan(20);
      expect(data.grammarItems.length).toBeGreaterThanOrEqual(3);

      const seenIds = new Set<string>();
      data.grammarItems.forEach((item) => {
        expect(item.id).toBeTruthy();
        expect(seenIds.has(item.id)).toBe(false);
        seenIds.add(item.id);
        expect(item.from).toBeLessThan(item.to);
        expect(item.text).not.toBe(item.originalText);
        expect(data.initialMarkdown.slice(item.from, item.to)).toBe(item.originalText);
      });
      for (let index = 1; index < data.grammarItems.length; index += 1) {
        expect(data.grammarItems[index].from).toBeGreaterThanOrEqual(
          data.grammarItems[index - 1].to,
        );
      }
      expect(data.continuationSteps.length).toBeGreaterThanOrEqual(3);
    }
  });

  it("keeps the comma attached when English suggestions are accepted in order", () => {
    const data = SHOWCASE_AI_FLOW_DATA.en;
    const demandItem = data.grammarItems[0];
    expect(demandItem.originalText).toBe("demand");
    expect(demandItem.text).toBe("demands");

    let markdown = applySampleEdit(data.initialMarkdown, demandItem);
    const remapped = remapGrammarItemsAfterEdit(data.grammarItems, demandItem);
    const recalled = remapped[1];
    expect(recalled.id).toBe(data.grammarItems[1].id);
    expect(markdown.slice(recalled.from, recalled.to)).toBe(recalled.originalText);

    markdown = applySampleEdit(markdown, recalled);
    expect(markdown).toBe(
      "In an era of relentless distraction, true thinking demands a quiet sanctuary. Between thoughtful margins, thoughts crystallize into lasting prose.",
    );
    const afterSecond = remapGrammarItemsAfterEdit(remapped, recalled);
    expect(markdown.slice(afterSecond[2].from, afterSecond[2].to)).toBe("lasting prose.");
    expect(applySampleEdit(markdown, afterSecond[2])).toContain(
      "Between thoughtful margins, thoughts crystallize into enduring prose.",
    );
  });

  it.each(["zh", "en"] as const)(
    "applies each %s edit to the current draft and continues from it",
    (locale) => {
      const flow = SHOWCASE_AI_FLOW_DATA[locale];
      let markdown = flow.initialMarkdown;
      let items = flow.grammarItems;
      for (const [index] of items.entries()) {
        const edit = items[index];
        expect(markdown.slice(edit.from, edit.to)).toBe(edit.originalText);
        markdown = applySampleEdit(markdown, edit);
        items = remapGrammarItemsAfterEdit(items, edit);
      }

      const expectedEdits =
        locale === "zh"
          ? ["书写的本真。", "所取代；然而"]
          : ["thinking demands", "margins, thoughts crystallize into enduring prose."];
      for (const text of expectedEdits) expect(markdown).toContain(text);
      const continuation = flow.continuationSteps.map(({ text }) => text).join("");
      expect(continuation).toMatch(locale === "zh" ? /^在宣纸/ : /^ With each stroke,/);
    },
  );

  it("handles grammar dismissal state and queue exhaustion", () => {
    expect(resolveGrammarDismissal({ activeIndex: 1 }, 3)).toEqual({
      grammarIndex: 1,
      enterContinuation: false,
    });
    expect(resolveGrammarDismissal({ activeIndex: 2 }, 3)).toEqual({
      grammarIndex: 2,
      enterContinuation: false,
    });
    expect(resolveGrammarDismissal({}, 3)).toEqual({
      grammarIndex: 0,
      enterContinuation: false,
    });
    expect(resolveGrammarDismissal(null, 3)).toEqual({
      grammarIndex: 3,
      enterContinuation: true,
    });
    expect(resolveGrammarDismissal(undefined, 3)).toEqual({
      grammarIndex: 3,
      enterContinuation: true,
    });
  });

  it("skips the English comma suggestion and continues from the unchanged passage", () => {
    const { initialMarkdown, grammarItems, continuationSteps } = SHOWCASE_AI_FLOW_DATA.en;
    const first = grammarItems[0];
    const afterFirst = applySampleEdit(initialMarkdown, first);
    const active = remapGrammarItemsAfterEdit(grammarItems, first);
    const tracker = new ShowcaseSuggestionTracker();
    tracker.replace(active, (index) => ({ stage: "grammar", index }));
    tracker.take(first.id);
    tracker.retain(activeSuggestionItemIds(active.slice(2)));

    const dismissal = resolveGrammarDismissal({ activeIndex: 2 }, active.length);
    expect(dismissal.enterContinuation).toBe(false);
    expect(tracker.take(active[1].id)).toBeUndefined();
    const next = active[dismissal.grammarIndex];
    expect(tracker.take(next.id)).toEqual({ stage: "grammar", index: 2 });
    const continued = applySampleEdit(afterFirst, next) + continuationSteps[0].text;
    expect(continued).toContain(
      "Between thoughtful margins thoughts crystallize into enduring prose. With each stroke,",
    );
  });

  it("only consumes a known accepted suggestion id once and ignores unknown ids", () => {
    const tracker = new ShowcaseSuggestionTracker();
    tracker.replace([{ id: "grammar-0" }, { id: "grammar-1" }], (index) => ({
      stage: "grammar",
      index,
    }));
    expect(tracker.take("typed-by-user")).toBeUndefined();
    expect(tracker.take("grammar-0")).toEqual({ stage: "grammar", index: 0 });
    expect(tracker.take("grammar-0")).toBeUndefined();
    tracker.retain(activeSuggestionItemIds([{ id: "grammar-1" }]));
    expect(tracker.has("grammar-0")).toBe(false);
    expect(tracker.take("grammar-1")).toEqual({ stage: "grammar", index: 1 });
    tracker.replace([{ id: "new" }], () => ({ stage: "continuation", index: 0 }));
    tracker.clear();
    expect(tracker.has("new")).toBe(false);
  });

  it("cannot accept a dismissed or overwritten suggestion from the previous queue", () => {
    const tracker = new ShowcaseSuggestionTracker();
    tracker.replace([{ id: "dismissed" }, { id: "overwritten" }], (index) => ({
      stage: "grammar",
      index,
    }));
    tracker.retain(activeSuggestionItemIds([{ id: "overwritten" }]));
    expect(tracker.take("dismissed")).toBeUndefined();
    tracker.replace([{ id: "current" }], (index) => ({ stage: "continuation", index }));
    expect(tracker.take("overwritten")).toBeUndefined();
    expect(tracker.take("current")).toEqual({ stage: "continuation", index: 0 });
  });

  it("wires the restored editor acceptance callback without document transition listeners", () => {
    const source = readFileSync(new URL("ai-showcase-editor.tsx", moduleDir), "utf8");
    expect(source).toContain("onSuggestionAccepted={handleSuggestionAccepted}");
    expect(source).not.toContain("subscribeTransitions");
    expect(source).toContain("resolveGrammarDismissal(current, activeData.grammarItems.length)");
    expect(source).toContain("trackerRef.current.retain(");
  });
});

describe("workspace search matching and locating data", () => {
  const docs: WorkspaceSearchDoc[] = [
    {
      id: "a",
      filename: "a.md",
      markdown: "# 标题\n第二天，文字落在纸上。\n最后一行",
    },
    { id: "b", filename: "b.md", markdown: "Another Words line\nno match here" },
  ];

  it("finds case-insensitive matches with line and column coordinates", () => {
    const result = searchWorkspace(docs, "文字");
    expect(result.total).toBe(1);
    expect(result.groups).toHaveLength(1);
    expect(result.flat[0]).toMatchObject({
      docId: "a",
      filename: "a.md",
      line: 2,
      column: 4,
      hit: "文字",
      prefix: "第二天，",
      suffix: "落在纸上。",
    });

    const english = searchWorkspace(docs, "words");
    expect(english.total).toBe(1);
    expect(english.flat[0]).toMatchObject({ docId: "b", line: 1, hit: "Words" });
  });

  it("returns all matches in a line and empty results for blank or missing queries", () => {
    expect(findLineMatches("abc abc", "ABC")).toEqual([
      { start: 0, end: 3 },
      { start: 4, end: 7 },
    ]);
    expect(findLineMatches("abc", "   ")).toEqual([]);
    expect(searchWorkspace(docs, "   ").total).toBe(0);
    expect(searchWorkspace(docs, "不存在").groups).toEqual([]);
  });

  it("splits CRLF lines for locator previews", () => {
    expect(getDocLines("a\r\nb\nc")).toEqual(["a", "b", "c"]);
  });

  it("preserves source offsets through Unicode case folding and treats punctuation literally", () => {
    expect(findLineMatches("İ words WORDS", "words")).toEqual([
      { start: 2, end: 7 },
      { start: 8, end: 13 },
    ]);
    expect(findLineMatches("a.*b acb", ".*")).toEqual([{ start: 1, end: 3 }]);
  });
});

describe("local scroll math", () => {
  it("maps an element passing through the viewport from 0 to 1", () => {
    expect(localScrollProgress({ top: 800, height: 400 }, 800)).toBe(0);
    expect(localScrollProgress({ top: -400, height: 400 }, 800)).toBe(1);
    expect(localScrollProgress({ top: 200, height: 400 }, 800)).toBeCloseTo(0.5);
    expect(localScrollProgress({ top: 100, height: 0 }, 800)).toBe(0);
  });

  it("detects when the element fully leaves the viewport", () => {
    expect(isElementOutOfView({ top: 820, bottom: 1200 }, 800)).toBe(true);
    expect(isElementOutOfView({ top: -400, bottom: 0 }, 800)).toBe(true);
    expect(isElementOutOfView({ top: 100, bottom: 500 }, 800)).toBe(false);
  });

  it("maps only the MDX canvas's pinned travel, in either scroll direction", () => {
    const height = 1200;
    const pin = { top: 72, height: 800 };
    expect(stickyScrollProgress({ top: 90, height }, { ...pin, top: 90 })).toBe(0);
    expect(stickyScrollProgress({ top: -128, height }, pin)).toBe(0.5);
    expect(stickyScrollProgress({ top: -328, height }, pin)).toBe(1);
    expect(stickyScrollProgress({ top: -428, height }, { ...pin, top: -28 })).toBe(1);
    expect(stickyScrollProgress({ top: -128, height }, pin)).toBe(0.5);
    expect(stickyScrollProgress({ top: -128, height: 800 }, pin)).toBe(0);
  });

  it("maps scroll progress onto continuous left-to-right and right-to-left wipe splits", () => {
    // #features: left -> right from WRITING_WIPE_START to 100
    expect(wipeSplitFromProgress(0, WRITING_WIPE_START, WRITING_WIPE_END)).toBe(WRITING_WIPE_START);
    expect(wipeSplitFromProgress(0.08, WRITING_WIPE_START, WRITING_WIPE_END)).toBe(
      WRITING_WIPE_START,
    );
    expect(wipeSplitFromProgress(0.47, WRITING_WIPE_START, WRITING_WIPE_END)).toBeCloseTo(
      (WRITING_WIPE_START + WRITING_WIPE_END) / 2,
      4,
    );
    expect(wipeSplitFromProgress(0.86, WRITING_WIPE_START, WRITING_WIPE_END)).toBe(100);
    expect(wipeSplitFromProgress(1, WRITING_WIPE_START, WRITING_WIPE_END)).toBe(100);

    // #mdx: right -> left from MDX_WIPE_START to 0
    expect(wipeSplitFromProgress(0, MDX_WIPE_START, MDX_WIPE_END)).toBe(MDX_WIPE_START);
    expect(wipeSplitFromProgress(0.08, MDX_WIPE_START, MDX_WIPE_END)).toBe(MDX_WIPE_START);
    expect(wipeSplitFromProgress(0.47, MDX_WIPE_START, MDX_WIPE_END)).toBeCloseTo(
      MDX_WIPE_START / 2,
      4,
    );
    expect(wipeSplitFromProgress(0.86, MDX_WIPE_START, MDX_WIPE_END)).toBe(0);
    expect(wipeSplitFromProgress(1, MDX_WIPE_START, MDX_WIPE_END)).toBe(0);

    expect(resolveWipeState(100)).toBe("preview");
    expect(resolveWipeState(99.5)).toBe("preview");
    expect(resolveWipeState(99.4)).toBe("split");
    expect(resolveWipeState(50)).toBe("split");
    expect(resolveWipeState(0.6)).toBe("split");
    expect(resolveWipeState(0.5)).toBe("source");
    expect(resolveWipeState(0)).toBe("source");

    expect(resolveWipeDominantMode(50)).toBe("preview");
    expect(resolveWipeDominantMode(49.9)).toBe("source");
  });
});

describe("site-features module guardrails", () => {
  it("default-exports SiteFeatures and keeps section order with lazy loading", () => {
    expect(indexSource).toContain("export default function SiteFeatures");
    const anchors = ['id="features"', 'id="details"', 'id="themes"', 'id="mdx"', 'id="ai"'];
    const positions = anchors.map((anchor) => indexSource.indexOf(anchor));
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect(positions).toEqual(positions.toSorted((a, b) => a - b));
    for (const name of ["editor-feature-demo.tsx", "theme-preview.tsx", "ai-feature-demo.tsx"]) {
      const demo = moduleSources.find((file) => file.name === name)?.source;
      expect(demo).toContain("next/dynamic");
      expect(demo).toContain("ssr: false");
      expect(demo).toContain("<NearViewport");
    }
    expect(indexSource).not.toContain("eyebrow");
  });

  it("restores old implementations locally without importing deleted shell files", () => {
    for (const { name, source } of moduleSources) {
      const localSource =
        name === "use-site-theme.ts" ? source.replace('from "../../lib/site-theme"', "") : source;
      expect(localSource, `${name} should stay module-local`).not.toMatch(/from\s+["']\.\.\//);
      expect(source, `${name} should not call external inference`).not.toMatch(
        /\bfetch\s*\(|XMLHttpRequest|WebSocket|EventSource/,
      );
    }
    const liveEditor = moduleSources.find((file) => file.name === "site-live-editor.tsx");
    expect(liveEditor?.source).toContain("@md-editor/app-ui");
    expect(liveEditor?.source).toContain("@md-editor/core");
    expect(liveEditor?.source).toContain("@md-editor/editor");
    expect(liveEditor?.source).toContain("switchEditorModeSafely");
    const editorDemo = moduleSources.find((file) => file.name === "editor-feature-demo.tsx");
    expect(editorDemo?.source).toContain("mdxMode={mdx}");
    expect(editorDemo?.source.match(/<WipeLiveEditor/g)).toHaveLength(1);
    const wipeEditor = moduleSources.find((file) => file.name === "wipe-live-editor.tsx");
    expect(wipeEditor?.source).toContain("subscribeTransitions");
    expect(wipeEditor?.source).toContain('replaceIntent: "same"');
    expect(wipeEditor?.source).toContain('role="separator"');
  });

  it("keeps the writing pin local, short and independent of the MDX pin", () => {
    for (const token of [
      "--site-bg",
      "--site-surface",
      "--site-ink",
      "--site-accent",
      "--site-muted",
      "--site-line",
    ]) {
      expect(cssSource).toContain(token);
    }
    expect(cssSource).not.toMatch(/--site-(bg|surface|ink|accent|muted|line)\s*:/);
    expect(cssSource.match(/position:\s*sticky/g)).toHaveLength(1);
    expect(cssSource).toMatch(/\.sf-mdx__pin\s*\{[^}]+position:\s*sticky/);
    expect(cssSource).not.toContain(".sf-writing__");
    expect(writingCss).toMatch(/\.sf-writing__pin\s*\{[^}]+position:\s*sticky/);
    expect(writingCss).toMatch(/\.sf-writing__track::after\s*\{[^}]+height:\s*90svh/);
    expect(writingCss).toMatch(/pointer: fine.*prefers-reduced-motion: no-preference/);
    expect(writingCss).not.toMatch(/\.sf-mdx|scroll-snap|position:\s*fixed/);
    expect(wipeCss).toContain("clip-path: inset(0 0 0 var(--sf-wipe-x");
    expect(wipeCss).toContain("transform: translateX(var(--sf-wipe-x");
    expect(wipeCss).toContain("prefers-reduced-motion: reduce");
    expect(wipeCss).not.toMatch(/transition:\s*all/);
    expect(wipeCss).not.toMatch(/position:\s*fixed/);
    expect(cssSource).not.toMatch(/position:\s*fixed/);
    expect(cssSource).not.toMatch(/scroll-snap/);
    expect(cssSource).not.toMatch(/transition:\s*all/);
    expect(cssSource).not.toMatch(/html\[data-theme/);
    expect(cssSource).toContain("--theme-surface: var(--sf-surface)");
  });

  it("keeps the theme preview local buttons to one group and syncs with the site theme", () => {
    const theme = readFileSync(new URL("theme-preview.tsx", moduleDir), "utf8");
    expect(theme).toContain("useSiteThemePreview");
    expect(theme).toContain("<SiteLiveEditor");
    expect(theme).not.toContain("html[data-theme]");
    expect(theme.match(/<fieldset/g)?.length).toBe(1);
    expect(theme).toContain('type="radio"');
    expect(theme).toContain('import "./theme-preview.css"');
  });
});

describe("site-features draw scene contract", () => {
  const sourceOf = (name: string) =>
    moduleSources.find((source) => source.name === name)?.source ?? "";

  it("marks writing and mdx on the real editor module without touching CodeMirror", () => {
    const editor = sourceOf("editor-feature-demo.tsx");
    expect(editor).toContain('data-draw-scene={mdx ? "mdx" : "writing"}');
    expect(editor).toContain('data-draw={mdx ? "frame" : undefined}');
    expect(editor).toContain('data-draw-mdx-stage={mdx ? "true" : undefined}');
    expect(sourceOf("site-live-editor.tsx")).not.toContain("data-draw");
    expect(sourceOf("wipe-live-editor.tsx")).not.toContain("data-draw");
  });

  it("marks all four detail cards, the theme frame, and the AI frame and static hint", () => {
    const details = sourceOf("feature-details.tsx");
    expect(details).toContain('className="sf-details" data-draw-scene="details"');
    expect(details).toContain('className="sf-detail__copy" data-draw="reveal"');
    expect(details).toContain('className="sf-detail__visual" data-draw="frame"');

    const theme = sourceOf("theme-preview.tsx");
    expect(theme).toContain('className="sf-theme-preview" data-draw-scene="theme"');
    expect(theme).toContain('data-draw="frame"');
    expect(theme).not.toContain("drawTarget");

    const aiDemo = sourceOf("ai-feature-demo.tsx");
    expect(aiDemo).toContain('data-draw-scene="ai"');
    expect(aiDemo.match(/data-draw="reveal"/g)).toHaveLength(3);
    const aiEditor = sourceOf("ai-showcase-editor.tsx");
    expect(aiEditor.match(/data-draw=/g)).toHaveLength(1);
    expect(aiEditor).toContain('data-draw="frame"');
    expect(aiEditor).not.toContain('data-draw="reveal"');
  });

  it("keeps the engine contract free of resize, overlays, and extra measurements", () => {
    for (const name of [
      "editor-feature-demo.tsx",
      "feature-details.tsx",
      "theme-preview.tsx",
      "ai-feature-demo.tsx",
      "ai-showcase-editor.tsx",
      "search-detail-demo.tsx",
      "focus-detail-editor.tsx",
      "site-live-editor.tsx",
      "wipe-live-editor.tsx",
    ]) {
      const source = sourceOf(name);
      expect(source, `${name} must not own resize targets`).not.toContain('data-draw="resize"');
      expect(source, `${name} must not measure DOM`).not.toMatch(
        /ResizeObserver|MutationObserver|data-draw-layer/,
      );
    }
  });
});
