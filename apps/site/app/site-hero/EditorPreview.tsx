"use client";

import {
  Bars3BottomLeftIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  DocumentTextIcon,
  EllipsisHorizontalIcon,
  FolderIcon,
  FolderOpenIcon,
  MagnifyingGlassIcon,
  ViewColumnsIcon,
} from "@heroicons/react/24/outline";
import { useMemo } from "react";
import type { HeroCopy } from "./copy";
import styles from "./site-hero.module.css";

function FileTree({ copy }: { copy: HeroCopy }) {
  return (
    <aside className={styles.sidebar} aria-hidden="true" data-hero-draw="sidebar">
      <div className={styles.sidebarToolbar}>
        <div className={styles.windowLights}>
          <i />
          <i />
          <i />
        </div>
        <div className={styles.tools}>
          <FolderOpenIcon />
          <Bars3BottomLeftIcon />
          <MagnifyingGlassIcon />
        </div>
      </div>
      <div className={styles.tree}>
        <p className={styles.workspace}>{copy.workspace}</p>
        <ul>
          <li>
            <div className={styles.treeRow}>
              <ChevronDownIcon />
              <FolderOpenIcon />
              {copy.folder}
            </div>
            <ul>
              <li className={styles.selected}>
                <DocumentTextIcon />
                <span>{copy.file}</span>
              </li>
              {copy.files.map((file) => (
                <li className={styles.treeRow} key={file}>
                  <DocumentTextIcon />
                  <span>{file}</span>
                </li>
              ))}
            </ul>
          </li>
        </ul>
        <div className={styles.outline} data-hero-draw="outline">
          <p className={styles.workspace}>{copy.outline}</p>
          <ol>
            <li>{copy.title}</li>
            <li>{copy.section}</li>
          </ol>
        </div>
        <ul>
          <li>
            <div className={styles.treeRow}>
              <ChevronDownIcon />
              <FolderOpenIcon />
              {copy.drafts}
            </div>
            <ul>
              <li className={styles.treeRow}>
                <DocumentTextIcon />
                <span>{copy.draft}</span>
              </li>
            </ul>
          </li>
          <li className={styles.treeRow}>
            <ChevronRightIcon />
            <FolderIcon />
            {copy.archive}
          </li>
        </ul>
      </div>
    </aside>
  );
}

export function EditorPreview({ copy, html }: { copy: HeroCopy; html: string }) {
  // Keep the compiled nodes in place across unrelated section renders.
  const compiled = useMemo(() => ({ __html: html }), [html]);

  return (
    <figure
      id="preview-stage"
      className={styles.preview}
      aria-label={copy.preview}
      data-hero-draw="window"
      data-hero-content=""
    >
      <FileTree copy={copy} />
      <div className={styles.editor}>
        <div className={styles.toolbar} aria-hidden="true">
          <span>{copy.file}</span>
          <div className={styles.tools}>
            <ViewColumnsIcon />
            <EllipsisHorizontalIcon />
          </div>
        </div>
        <article className={styles.paper}>
          {/* This fragment is generated from the sample by @md-editor/compiler. */}
          <div className={styles.document} dangerouslySetInnerHTML={compiled} />
        </article>
        <div className={styles.status}>
          <span>{copy.formatted}</span>
        </div>
      </div>
    </figure>
  );
}
