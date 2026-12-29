import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SiteLogView } from "../components/site-log/site-log-view";

// apps/site 的 vitest 默认按经典 JSX 转换 .tsx，Next 运行期则由自动 JSX 接管；
// 测试里补上全局 React，保证组件在 Node 环境可被服务端渲染。
(globalThis as typeof globalThis & { React?: typeof React }).React = React;
import type { SiteLogSourcesData } from "../components/site-log/site-log-model";
import { makeSources } from "./site-log-fixtures";

function renderView(locale: string, sources: SiteLogSourcesData): string {
  return renderToStaticMarkup(createElement(SiteLogView, { locale, sources }));
}

function countEntries(markup: string): number {
  return (markup.match(/data-version=/gu) ?? []).length;
}

describe("site-log view server render", () => {
  it("renders the latest 5 versions in one list with 40px-row markup, latest badge, left date and right download trigger", () => {
    const sources = makeSources({ desktop: 25, web: 19, model: 6 });
    const markup = renderView("zh", sources);

    expect(markup).toContain("更新记录");
    expect(markup).toContain("搜索版本号或更新内容");
    expect(markup).toContain("加载更早版本 ↓");
    expect(markup).toContain("已显示 5 / 共 25 个版本");
    expect(markup).toContain("data-site-log");
    expect(countEntries(markup)).toBe(5);
    expect(markup).toContain("v1.25.0");
    expect(markup.indexOf("v1.25.0")).toBeLessThan(markup.indexOf("v1.24.0"));
    expect(markup).toContain("最新");
    expect(markup).toContain("下载此版本");
    expect(markup).toContain('aria-selected="true"');
    expect(markup).toContain("桌面端");
    expect(markup).toContain("Web 版");
    expect(markup).toContain("模型");
  });

  it("removes repository paths and old timeline/sidebar copy", () => {
    const markup = renderView("zh", makeSources({ desktop: 25, web: 19, model: 6 }));
    expect(markup).not.toContain("apps/desktop");
    expect(markup).not.toContain("apps/web");
    expect(markup).not.toContain("CHANGELOG.md");
    expect(markup).not.toContain("CHANGELOG_EN.md");
    expect(markup).not.toContain("changelog.json");
    expect(markup).not.toContain("时间轴");
  });

  it("shows a short list completely with total count and no load-more button", () => {
    const markup = renderView("zh", makeSources({ desktop: 3 }));
    expect(countEntries(markup)).toBe(3);
    expect(markup).toContain("共 3 个版本");
    expect(markup).not.toContain("加载更早版本 ↓");
  });

  it("uses English copy for non-zh locales", () => {
    const markup = renderView("en", makeSources({ desktop: 25 }));
    expect(markup).toContain("Changelog");
    expect(markup).toContain("Search versions or release notes");
    expect(markup).toContain("Load older versions ↓");
    expect(markup).toContain("5 of 25 versions shown");
    expect(markup).toContain("Latest");
  });

  it("renders a retry action when a source failed to load", () => {
    const sources = makeSources({ desktop: 25 });
    sources.desktop = { status: "error", entries: [] };
    const markup = renderView("zh", sources);
    expect(markup).toContain('role="alert"');
    expect(markup).toContain("更新记录加载失败，请检查网络后重试。");
    expect(markup).toContain("重试");
    expect(countEntries(markup)).toBe(0);
  });

  it("renders an empty state for an empty source", () => {
    const markup = renderView("zh", makeSources({ desktop: 0 }));
    expect(markup).toContain("暂无更新记录。");
    expect(countEntries(markup)).toBe(0);
  });
});
