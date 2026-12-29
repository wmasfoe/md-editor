"use client";

import {
  ArrowPathIcon,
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
import { useMemo, useRef } from "react";
import type { HeroCopy } from "./copy";
import styles from "./site-hero.module.css";
import { usePreviewMotion } from "./use-preview-motion";

function FileTree({ copy }: { copy: HeroCopy }) {
  return (
    <aside className={styles.sidebar} aria-hidden="true">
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
  const paper = useRef<HTMLElement>(null);
  // Keep the compiled nodes in place when the replay control hydrates.
  const compiled = useMemo(() => ({ __html: html }), [html]);
  const replay = usePreviewMotion(paper, html);

  return (
    <figure id="preview-stage" className={styles.preview} aria-label={copy.preview}>
      <FileTree copy={copy} />
      <div className={styles.editor}>
        <div className={styles.toolbar} aria-hidden="true">
          <span>{copy.file}</span>
          <div className={styles.tools}>
            <ViewColumnsIcon />
            <EllipsisHorizontalIcon />
          </div>
        </div>
        <article className={styles.paper} ref={paper} data-hero-preview="">
          {/* This fragment is generated from the sample by @md-editor/compiler. */}
          <div className={styles.document} dangerouslySetInnerHTML={compiled} />
          {/* SVG units match the paper’s CSS pixels so each tip can land on the actual text. */}
          <svg className={styles.cursors} aria-hidden="true" focusable="false">
            {[styles.inkCursor, styles.accentCursor, styles.brownCursor].map((color) => (
              <g className={color} data-hero-cursor="" key={color}>
                <path
                  d="M0 0 1.9 17.3 5.8 13.2 9.1 19.2 12 17.6 8.6 11.6 14.6 10.5Z"
                  transform="scale(1.14)"
                />
              </g>
            ))}
          </svg>
        </article>
        <div className={styles.status}>
          <span>{copy.formatted}</span>
          <button type="button" className={styles.replay} onClick={replay} hidden={!replay}>
            <ArrowPathIcon aria-hidden="true" />
            {copy.replay}
          </button>
        </div>
      </div>
    </figure>
  );
}
