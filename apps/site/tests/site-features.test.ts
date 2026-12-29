import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  getSiteFeaturesCopy,
  resolveSiteFeaturesLocale,
  type SiteFeaturesCopy,
} from "../app/site-features/copy";
import {
  acceptAiSuggestion,
  appendContinuation,
  applyPolishEdits,
  buildMdxSource,
  createAiDemoState,
  dismissAiSuggestion,
  requestAiSuggestion,
  resetAiDemo,
  setAiMode,
  updateAiText,
} from "../app/site-features/logic";

const indexSource = readFileSync(
  new URL("../app/site-features/index.tsx", import.meta.url),
  "utf8",
);
const cssSource = readFileSync(
  new URL("../app/site-features/site-features.css", import.meta.url),
  "utf8",
);

function expectArticleMatchesSource(copy: SiteFeaturesCopy) {
  const { article } = copy;
  expect(article.source).toContain(`# ${article.title}`);
  expect(article.source).toContain(`> ${article.quote}`);
  expect(article.source).toContain(article.paragraph);
  for (const item of article.list) {
    expect(article.source).toContain(`- ${item}`);
  }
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

  it("exposes complete Chinese and English module copy", () => {
    const zh = getSiteFeaturesCopy("zh-CN");
    const en = getSiteFeaturesCopy("en-US");

    expect(zh.locale).toBe("zh");
    expect(en.locale).toBe("en");
    expect(zh.sections.features.title).toBe("从清晨，到深夜。");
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
    expect(zh.sections.preview.themes).toEqual({ paper: "宣纸", charcoal: "炭焙" });
    expect(en.sections.preview.themes).toEqual({ paper: "Paper", charcoal: "Charcoal" });
    expect(zh.sections.ai.modes.local.label).toBe("本地");
    expect(zh.sections.ai.modes.cloud.label).toBe("云端");
    expect(en.sections.ai.modes.local.label).toBe("On-device");
    expect(en.sections.ai.modes.cloud.label).toBe("Cloud");

    expectArticleMatchesSource(zh);
    expectArticleMatchesSource(en);
  });
});

describe("site-features layout guards", () => {
  it("default-exports SiteFeatures and keeps the required section order", () => {
    expect(indexSource).toContain("export default function SiteFeatures");
    const anchors = ['id="features"', 'id="details"', 'id="themes"', 'id="mdx"', 'id="ai"'];
    const positions = anchors.map((anchor) => indexSource.indexOf(anchor));
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect(positions).toEqual(positions.toSorted((a, b) => a - b));
  });

  it("lazy-loads demos and imports nothing from shared site files", () => {
    expect(indexSource).toContain("next/dynamic");
    expect(indexSource).not.toMatch(/\.\.\//);
    expect(indexSource).toContain("ssr: false");
  });

  it("consumes shell site variables without redefining them or locking scroll", () => {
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
    expect(cssSource).not.toMatch(/position:\s*(sticky|fixed)/);
    expect(cssSource).not.toMatch(/scroll-snap/);
    expect(cssSource).not.toMatch(/transition:\s*all/);
    expect(cssSource).not.toMatch(/html\[data-theme/);
    expect(cssSource).toContain('[data-preview-theme="paper"]');
    expect(cssSource).toContain('[data-preview-theme="charcoal"]');
  });
});

describe("AI demo state machine", () => {
  it("accepts a polish suggestion with Tab-equivalent state transition", () => {
    const copy = getSiteFeaturesCopy("zh");
    const initial = createAiDemoState(copy);
    expect(initial.text).toBe(copy.sections.ai.draft.initialText);
    expect(initial.mode).toBe("local");
    expect(initial.status).toBe("idle");

    const suggesting = requestAiSuggestion(initial, "polish", copy);
    expect(suggesting.status).toBe("suggesting");
    expect(suggesting.suggestion?.kind).toBe("polish");
    expect(suggesting.suggestion?.nextText).toBe(
      "清晨的桌面很安静。我想把昨天没写完的句子，接着写下去。",
    );

    const accepted = acceptAiSuggestion(suggesting);
    expect(accepted.status).toBe("accepted");
    expect(accepted.suggestion).toBeNull();
    expect(accepted.text).toBe(suggesting.suggestion?.nextText);
  });

  it("dismisses a continuation without changing the text", () => {
    const copy = getSiteFeaturesCopy("en");
    const initial = createAiDemoState(copy);
    const suggesting = requestAiSuggestion(initial, "continue", copy);
    expect(suggesting.suggestion?.nextText).toBe(
      `${initial.text} ${copy.sections.ai.draft.continuationText}`,
    );

    const dismissed = dismissAiSuggestion(suggesting);
    expect(dismissed.status).toBe("dismissed");
    expect(dismissed.suggestion).toBeNull();
    expect(dismissed.text).toBe(initial.text);
  });

  it("appends continuations with locale-aware spacing", () => {
    expect(appendContinuation("正文。", "后一句。", "zh")).toBe("正文。后一句。");
    expect(appendContinuation("A sentence.", "Next one.", "en")).toBe("A sentence. Next one.");
    expect(appendContinuation("", "Next one.", "en")).toBe("Next one.");
  });

  it("reports a clean draft when polish edits do not apply", () => {
    const copy = getSiteFeaturesCopy("zh");
    const state = { ...createAiDemoState(copy), text: "已经写通的句子。" };
    expect(applyPolishEdits(state.text, copy.sections.ai.draft.polishEdits)).toBeNull();
    const next = requestAiSuggestion(state, "polish", copy);
    expect(next.status).toBe("clean");
    expect(next.suggestion).toBeNull();
  });

  it("clears stale suggestions on edit and supports mode switch and reset", () => {
    const copy = getSiteFeaturesCopy("zh");
    const initial = createAiDemoState(copy);
    const suggesting = requestAiSuggestion(initial, "continue", copy);
    const edited = updateAiText(suggesting, "新的开头。");
    expect(edited.text).toBe("新的开头。");
    expect(edited.suggestion).toBeNull();
    expect(edited.status).toBe("idle");

    expect(setAiMode(edited, "cloud").mode).toBe("cloud");
    expect(resetAiDemo(copy)).toEqual(initial);
  });
});

describe("MDX comparison source", () => {
  it("builds source that matches the rendered Callout content", () => {
    const copy = getSiteFeaturesCopy("en");
    const source = buildMdxSource(copy.sections.mdx.rendered);
    expect(source).toContain("# Architecture notes");
    expect(source).toContain('<Callout type="info" title="Local-first">');
    expect(source).toContain("  Documents and components stay on disk.");
    expect(source.endsWith("</Callout>")).toBe(true);
  });
});
