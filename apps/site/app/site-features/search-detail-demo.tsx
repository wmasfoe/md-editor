"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { SiteFeaturesCopy } from "./copy";
import {
  SearchDetailView,
  useSearchDetailModel,
  type SearchDetailModel,
} from "./search-detail-view";
import type { WorkspaceSearchMatch } from "./workspace-search";

export interface SearchDetailDemoProps {
  readonly copy: SiteFeaturesCopy;
}

function locateLine(container: HTMLDivElement | null, line: number) {
  const target = container?.querySelector<HTMLElement>(`[data-line="${line}"]`);
  if (!container || !target) return;
  container.scrollTop +=
    target.getBoundingClientRect().top -
    container.getBoundingClientRect().top -
    (container.clientHeight - target.clientHeight) / 2;
}

/**
 * 搜索细节：在示例工作区的真实文稿里按行匹配，点击结果在文稿预览中定位并高亮。
 * 快捷键按仓库实际工作区搜索绑定（Mac：⌘⇧F）。
 */
export function SearchDetailDemo({ copy }: SearchDetailDemoProps) {
  const visual = copy.sections.details.visuals.search;
  const [query, setQuery] = useState(visual.defaultQuery);
  const [activeKey, setActiveKey] = useState("");
  const model: SearchDetailModel = useSearchDetailModel(copy, query, activeKey);
  const previewRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (model.active) locateLine(previewRef.current, model.active.line);
  }, [model.active]);

  const handleMatchClick = useCallback((match: WorkspaceSearchMatch, isActive: boolean) => {
    if (isActive) locateLine(previewRef.current, match.line);
    else setActiveKey(match.id);
  }, []);

  return (
    <SearchDetailView
      copy={copy}
      query={query}
      model={model}
      interactive
      previewRef={previewRef}
      inputRef={inputRef}
      onKeyDown={(event) => {
        if (
          (event.metaKey || event.ctrlKey) &&
          event.shiftKey &&
          !event.altKey &&
          event.code === "KeyF" &&
          !event.nativeEvent.isComposing
        ) {
          event.preventDefault();
          inputRef.current?.focus();
          inputRef.current?.select();
        }
      }}
      onQueryChange={(nextQuery) => {
        setQuery(nextQuery);
        setActiveKey("");
      }}
      onMatchClick={handleMatchClick}
    />
  );
}
