import type { SiteFeaturesDetailVisuals } from "./copy";

export function OutlineVisual({
  visual,
}: {
  readonly visual: SiteFeaturesDetailVisuals["outline"];
}) {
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

export function TableVisual({ visual }: { readonly visual: SiteFeaturesDetailVisuals["table"] }) {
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
