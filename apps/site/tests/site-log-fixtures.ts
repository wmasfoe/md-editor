import type {
  SiteLogMarkdownItem,
  SiteLogEntry,
  SiteLogSource,
  SiteLogSourcesData,
} from "../components/site-log/site-log-model";

function collectTexts(items: readonly SiteLogMarkdownItem[] | undefined): string {
  if (!items) {
    return "";
  }
  return items.map((item) => `${item.text} ${collectTexts(item.items)}`.trim()).join(" ");
}

/** 生成降序排列的日志条目夹具（index 0 为最新版本）。 */
export function makeEntry(
  source: SiteLogSource,
  index: number,
  count: number,
  overrides: Partial<SiteLogEntry> = {},
): SiteLogEntry {
  const version = `1.${count - index}.0`;
  const date = `2026-01-${String(Math.max(1, 28 - index)).padStart(2, "0")}`;
  const text = `更新内容 ${index + 1}`;
  const items = overrides.items ?? [{ text }];
  const searchText = [version, `v${version}`, overrides.date ?? date, collectTexts(items)]
    .join(" ")
    .toLowerCase();
  return {
    key: `${source}:${version}:${index}`,
    version,
    date,
    sourcePR: [],
    latest: index === 0,
    items,
    ...overrides,
    searchText: overrides.searchText ?? searchText,
  };
}

export function makeEntries(
  source: SiteLogSource,
  count: number,
  overrides: Partial<SiteLogEntry> = {},
): SiteLogEntry[] {
  return Array.from({ length: count }, (_, index) => makeEntry(source, index, count, overrides));
}

export function makeSources(
  counts: {
    desktop?: number;
    web?: number;
    model?: number;
  } = {},
): SiteLogSourcesData {
  return {
    desktop: {
      status: "ok",
      entries: makeEntries("desktop", counts.desktop ?? 0),
    },
    web: {
      status: "ok",
      entries: makeEntries("web", counts.web ?? 0),
    },
    model: {
      status: "ok",
      entries: makeEntries("model", counts.model ?? 0).map((entry) => ({
        ...entry,
        sections: [
          {
            title: "能力更新",
            items: [
              {
                type: "feat",
                title: entry.items?.[0]?.text ?? entry.version,
                description: "模型正文描述",
              },
            ],
          },
        ],
        items: undefined,
      })),
    },
  };
}
