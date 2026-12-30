"use client";

/**
 * @file site-log-entry.tsx
 * @module site/components/site-log
 * @description
 * 单条版本记录：版本号 / 最新朱砂标 / 日期同行靠左，桌面端下载入口靠右；
 * 正文同时支持 CHANGELOG 多级列表与模型仓库的分段条目。
 */

import { Fragment, type ReactNode } from "react";
import { tokenizeInlineMarkdown, type InlineToken } from "@md-editor/changelog";
import { buildModelPrUrl } from "../../lib/model-changelog";
import {
  buildAppPrUrl,
  buildVersionPackageLinks,
  resolveDistributionDomain,
} from "../../lib/site-links";
import { SiteDropdown } from "../site-dropdown";
import type { SiteLogCopy } from "./site-log-copy";
import {
  getEntryAnchorId,
  type SiteLogEntry,
  type SiteLogMarkdownItem,
  type SiteLogModelItem,
  type SiteLogSource,
} from "./site-log-model";
import styles from "./site-log.module.css";

interface SiteLogEntryViewProps {
  entry: SiteLogEntry;
  source: SiteLogSource;
  copy: SiteLogCopy;
  targeted: boolean;
}

export function SiteLogEntryView({ entry, source, copy, targeted }: SiteLogEntryViewProps) {
  const anchorId = getEntryAnchorId(entry.version);
  const headingId = anchorId ? `${anchorId}-title` : undefined;
  const prUrlBuilder = source === "model" ? buildModelPrUrl : buildAppPrUrl;

  return (
    <article
      id={anchorId ?? undefined}
      className={[styles.entry, targeted ? styles.entryTarget : ""].filter(Boolean).join(" ")}
      tabIndex={-1}
      data-entry-key={entry.key}
      data-version={entry.version}
      aria-labelledby={headingId}
    >
      <header className={styles.entryHeader}>
        <div className={styles.entryMeta}>
          {entry.version ? (
            <h2 id={headingId} className={styles.version}>
              v{entry.version}
            </h2>
          ) : null}
          {entry.latest ? <span className={styles.latestBadge}>{copy.latestBadge}</span> : null}
          {entry.impact === "major" ? (
            <span className={styles.importantBadge}>{copy.importantBadge}</span>
          ) : null}
          {entry.date ? (
            <time className={styles.date} dateTime={entry.date}>
              {entry.date}
            </time>
          ) : null}
        </div>
        {source === "desktop" && entry.version ? (
          <VersionDownloadDropdown version={entry.version} copy={copy} />
        ) : null}
      </header>

      {entry.sourcePR.length > 0 ? (
        <div className={styles.prLine}>
          <span className={styles.prLabel}>PR</span>
          <div className={styles.prList}>
            {entry.sourcePR.map((prNumber, index) => (
              <Fragment key={prNumber}>
                {index > 0 ? <span aria-hidden>,</span> : null}
                <a
                  className={styles.prLink}
                  href={prUrlBuilder(prNumber)}
                  target="_blank"
                  rel="noreferrer"
                  aria-label={copy.pullRequestAria(prNumber)}
                >
                  #{prNumber}
                </a>
              </Fragment>
            ))}
          </div>
        </div>
      ) : null}

      <div className={styles.entryBody}>
        {source === "model" ? (
          <ModelEntryBody entry={entry} copy={copy} />
        ) : (
          <MarkdownEntryBody items={entry.items ?? []} />
        )}
      </div>
    </article>
  );
}

function MarkdownEntryBody({ items }: { items: SiteLogMarkdownItem[] }) {
  if (items.length === 0) {
    return null;
  }
  return (
    <ul className={styles.itemList}>
      {items.map((item, index) => (
        <MarkdownItemView key={index} item={item} depth={0} />
      ))}
    </ul>
  );
}

function MarkdownItemView({ item, depth }: { item: SiteLogMarkdownItem; depth: number }) {
  const hasChildren = Boolean(item.items && item.items.length > 0);
  const isTopLevel = depth === 0;

  if (isTopLevel) {
    return (
      <li className={styles.item}>
        <span aria-hidden className={styles.itemBullet} />
        <div className={styles.itemText}>
          <span className={hasChildren ? styles.strongText : undefined}>
            {renderInlineMarkdown(item.text)}
          </span>
          {hasChildren ? (
            <ul className={styles.subList}>
              {item.items!.map((child, index) => (
                <MarkdownItemView key={index} item={child} depth={depth + 1} />
              ))}
            </ul>
          ) : null}
        </div>
      </li>
    );
  }

  return (
    <li className={styles.subItem}>
      <span aria-hidden className={styles.subBullet} />
      <div className={styles.itemText}>
        <span className={hasChildren ? styles.strongText : undefined}>
          {renderInlineMarkdown(item.text)}
        </span>
        {hasChildren ? (
          <ul className={styles.subList}>
            {item.items!.map((child, index) => (
              <MarkdownItemView key={index} item={child} depth={depth + 1} />
            ))}
          </ul>
        ) : null}
      </div>
    </li>
  );
}

function ModelEntryBody({ entry, copy }: { entry: SiteLogEntry; copy: SiteLogCopy }) {
  return (
    <>
      {entry.summary ? <p className={styles.modelSummary}>{entry.summary}</p> : null}
      {entry.sections?.map((section, sectionIndex) => (
        <section
          key={`${section.title ?? "section"}-${sectionIndex}`}
          className={styles.modelSection}
        >
          {section.title ? <h3 className={styles.modelSectionTitle}>{section.title}</h3> : null}
          {section.items.length > 0 ? (
            <ul className={styles.modelList}>
              {section.items.map((item, itemIndex) => (
                <ModelItemView
                  key={`${item.title ?? "item"}-${itemIndex}`}
                  item={item}
                  copy={copy}
                />
              ))}
            </ul>
          ) : null}
        </section>
      ))}
    </>
  );
}

function ModelItemView({ item, copy }: { item: SiteLogModelItem; copy: SiteLogCopy }) {
  const typeLabel = item.type ? copy.itemTypes[item.type] : undefined;
  if (!typeLabel && !item.title && !item.description) {
    return null;
  }
  return (
    <li className={styles.modelItem}>
      {typeLabel || item.title ? (
        <div className={styles.modelItemHead}>
          {typeLabel ? <span className={styles.typeBadge}>{typeLabel}</span> : null}
          {item.title ? <span className={styles.modelItemTitle}>{item.title}</span> : null}
        </div>
      ) : null}
      {item.description ? <p className={styles.modelItemDescription}>{item.description}</p> : null}
    </li>
  );
}

function VersionDownloadDropdown({ version, copy }: { version: string; copy: SiteLogCopy }) {
  const domain = resolveDistributionDomain();
  const links = buildVersionPackageLinks(version, domain);
  if (!links) {
    return null;
  }

  // 旧版下拉里的「全部架构」沿用同一历史直链格式，保持旧链接与入口可用。
  const portalBase = `https://${domain}`;
  const allArchitecturesUrl = `${portalBase.replace(/\/+$/u, "")}/desktop/#v${version}`;

  return (
    <SiteDropdown
      className={styles.downloadWrap}
      triggerClassName={styles.downloadButton}
      label={copy.downloadAria(version)}
      menuLabel={`${copy.directDownloads} v${version}`}
      title={`v${version} · ${copy.directDownloads}`}
      trigger={
        <>
          <DownloadIcon />
          <span className={styles.downloadLabelLong}>{copy.downloadVersion}</span>
          <span className={styles.downloadLabelShort}>{copy.downloadShort}</span>
          <ChevronIcon />
        </>
      }
      items={[
        {
          label: links.macos.label,
          href: links.macos.url,
          download: links.macos.fileName,
          detail: "DMG",
        },
        {
          label: links.windows.label,
          href: links.windows.url,
          download: links.windows.fileName,
          detail: "Setup.exe",
        },
        {
          label: links.linux.label,
          href: links.linux.url,
          download: links.linux.fileName,
          detail: "AppImage",
        },
        {
          label: copy.allArchitectures,
          href: allArchitecturesUrl,
          target: "_blank",
          separator: true,
          detail: <span aria-hidden>→</span>,
        },
      ]}
    />
  );
}

function DownloadIcon() {
  return (
    <svg
      className={styles.downloadIcon}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 4v11" />
      <path d="m7.5 10.5 4.5 4.5 4.5-4.5" />
      <path d="M5 19h14" />
    </svg>
  );
}

function ChevronIcon() {
  return (
    <svg
      className={styles.downloadChevron}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}

function renderInlineMarkdown(text: string): ReactNode[] {
  const tokens = tokenizeInlineMarkdown(text);
  if (tokens.length === 0) {
    return [text];
  }
  return tokens.map((token: InlineToken, index) => {
    switch (token.kind) {
      case "code":
        return (
          <code key={index} className={styles.inlineCode}>
            {token.text}
          </code>
        );
      case "bold":
        return (
          <strong key={index} className={styles.strongText}>
            {token.text}
          </strong>
        );
      case "link":
        return (
          <a
            key={index}
            className={styles.inlineLink}
            href={token.href}
            target="_blank"
            rel="noreferrer"
          >
            {token.text}
          </a>
        );
      default:
        return <Fragment key={index}>{token.text}</Fragment>;
    }
  });
}
