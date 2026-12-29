import { MagnifyingGlassIcon } from "@heroicons/react/24/outline";
import type { SiteFeaturesDetailVisuals } from "./copy";

export interface DetailVisualProps {
  readonly id: keyof SiteFeaturesDetailVisuals;
  readonly visuals: SiteFeaturesDetailVisuals;
}

function SearchVisual({ visual }: { readonly visual: SiteFeaturesDetailVisuals["search"] }) {
  return (
    <div className="sf-stage sf-stage--search" aria-hidden="true">
      <div className="sf-search">
        <div className="sf-search__bar">
          <MagnifyingGlassIcon className="sf-search__icon" />
          <span className="sf-search__query">{visual.query}</span>
          <kbd className="sf-keycap">{visual.shortcut}</kbd>
        </div>
        <p className="sf-search__meta">{visual.meta}</p>
        <ul className="sf-search__results">
          {visual.results.map((result) => (
            <li key={`${result.file}-${result.line}`} className="sf-search__result">
              <div className="sf-search__result-head">
                <span className="sf-search__file">{result.file}</span>
                <span className="sf-search__line">{result.line}</span>
              </div>
              <p className="sf-search__snippet">
                {result.prefix}
                <mark className="sf-mark">{result.hit}</mark>
                {result.suffix}
              </p>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function OutlineVisual({ visual }: { readonly visual: SiteFeaturesDetailVisuals["outline"] }) {
  return (
    <div className="sf-stage sf-stage--outline" aria-hidden="true">
      <div className="sf-outline">
        <div className="sf-outline__panel">
          <p className="sf-outline__title">{visual.title}</p>
          <ul className="sf-outline__items">
            {visual.items.map((item) => (
              <li
                key={item.label}
                className="sf-outline__item"
                data-level={item.level}
                data-active={item.active ? "true" : undefined}
              >
                {item.label}
              </li>
            ))}
          </ul>
        </div>
        <div className="sf-outline__doc">
          {visual.excerpt.map((line, index) => (
            <p
              key={`${index}-${line}`}
              className={index === 0 ? "sf-outline__doc-title" : "sf-outline__doc-line"}
            >
              {line}
            </p>
          ))}
        </div>
      </div>
    </div>
  );
}

function FocusVisual({ visual }: { readonly visual: SiteFeaturesDetailVisuals["focus"] }) {
  return (
    <div className="sf-stage sf-stage--focus" aria-hidden="true">
      <div className="sf-focus">
        <div className="sf-focus__top">
          <span>{visual.label}</span>
          <span className="sf-focus__switch">
            <span className="sf-focus__switch-thumb" />
            {visual.state}
          </span>
        </div>
        <div className="sf-focus__body">
          {visual.paragraphs.map((paragraph, index) => (
            <p
              key={`${index}-${paragraph.text}`}
              className={
                paragraph.active ? "sf-focus__line sf-focus__line--active" : "sf-focus__line"
              }
            >
              {paragraph.text}
              {paragraph.active ? <span className="sf-focus__caret" /> : null}
            </p>
          ))}
        </div>
      </div>
    </div>
  );
}

function TableVisual({ visual }: { readonly visual: SiteFeaturesDetailVisuals["table"] }) {
  return (
    <div className="sf-stage sf-stage--table" aria-hidden="true">
      <div className="sf-table-card">
        <div className="sf-table">
          <div className="sf-table__row sf-table__row--head">
            {visual.columns.map((column) => (
              <span key={column} className="sf-table__cell">
                {column}
              </span>
            ))}
          </div>
          {visual.rows.map((row, rowIndex) => (
            <div key={row[0]} className="sf-table__row">
              {row.map((cell, cellIndex) => {
                const active =
                  visual.activeCell[0] === rowIndex && visual.activeCell[1] === cellIndex;
                return (
                  <span
                    key={`${rowIndex}-${cellIndex}`}
                    className="sf-table__cell"
                    data-active={active ? "true" : undefined}
                  >
                    {cell}
                  </span>
                );
              })}
            </div>
          ))}
        </div>
        <div className="sf-table__hints">
          <span>
            <kbd className="sf-keycap">{visual.tabKey}</kbd>
            {visual.tabHint}
          </span>
          <span>
            <kbd className="sf-keycap">{visual.enterKey}</kbd>
            {visual.enterHint}
          </span>
        </div>
      </div>
    </div>
  );
}

/** 细节展示的四个静态界面片段；全部为 aria-hidden 装饰图，说明文字在左侧正文。 */
export function DetailVisual({ id, visuals }: DetailVisualProps) {
  switch (id) {
    case "search":
      return <SearchVisual visual={visuals.search} />;
    case "outline":
      return <OutlineVisual visual={visuals.outline} />;
    case "focus":
      return <FocusVisual visual={visuals.focus} />;
    case "table":
      return <TableVisual visual={visuals.table} />;
  }
}
