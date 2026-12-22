/**
 * @file line-break-fragment-context.ts
 * @description 片段化硬换行选区的容器上下文适配（应用内复制/粘贴用）。
 *
 * 复制时由调用方记录每个真实硬换行在源文档中的结构续行前缀；粘贴时仅在目标容器与源上下文
 * 不同时替换该结构前缀，保留额外故意空格/Tab 与原文。片段自身已经包含容器标记（整块复制）时
 * 不改编内部前缀；数据缺失或不自洽时返回 null 交由调用方拒绝/走原路径。
 */

import type { SyntaxNode } from "@lezer/common";
import { parser as lezerMarkdownParser } from "@lezer/markdown";
import { M1_MARKDOWN_EXTENSIONS } from "./extensions.ts";
import { hardBreakFragmentSites } from "./line-break-plain.ts";

const fragmentContextParser = lezerMarkdownParser.configure(M1_MARKDOWN_EXTENSIONS);
const PAYLOAD_CONTAINER_NODE_NAMES: ReadonlySet<string> = new Set([
  "Blockquote",
  "ListItem",
  "Task",
]);

function isInsidePayloadContainer(node: SyntaxNode): boolean {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (PAYLOAD_CONTAINER_NODE_NAMES.has(parent.name)) {
      return true;
    }
  }
  return false;
}

function selfContainedHardBreakKeys(source: string): ReadonlySet<string> {
  const keys = new Set<string>();
  const visit = (node: SyntaxNode): void => {
    if (node.name === "HardBreak" && isInsidePayloadContainer(node)) {
      keys.add(`${node.from}:${node.to}`);
    }
    for (let child = node.firstChild; child; child = child.nextSibling) {
      visit(child);
    }
  };
  visit(fragmentContextParser.parse(source).topNode);
  return keys;
}

/** 校验可选的源续行前缀数据与原始 payload 文本逐项吻合。 */
export function validateHardBreakFragmentPrefixes(
  markdown: string,
  sourcePrefixes: readonly string[],
): boolean {
  const sites = hardBreakFragmentSites(markdown);
  if (sites.length !== sourcePrefixes.length) {
    return false;
  }
  for (let index = 0; index < sites.length; index += 1) {
    const prefix = sourcePrefixes[index] ?? "";
    if (prefix.length > 0 && !markdown.startsWith(prefix, sites[index]?.to ?? 0)) {
      return false;
    }
  }
  return true;
}

/** 按目标容器前缀适配片段硬换行的续行前缀；上下文一致时逐字保留原文。 */
export function adaptHardBreakFragmentContext(
  markdown: string,
  sourcePrefixes: readonly string[],
  targetPrefix: string,
): string | null {
  const sites = hardBreakFragmentSites(markdown);
  if (sites.length !== sourcePrefixes.length) {
    return null;
  }
  if (sites.length === 0) {
    return markdown;
  }
  const selfContained = selfContainedHardBreakKeys(markdown);
  const replacements: { readonly from: number; readonly to: number; readonly insert: string }[] =
    [];
  for (let index = 0; index < sites.length; index += 1) {
    const site = sites[index];
    const sourcePrefix = sourcePrefixes[index];
    if (!site || sourcePrefix === undefined) {
      return null;
    }
    if (selfContained.has(`${site.from}:${site.to}`) || sourcePrefix === targetPrefix) {
      continue;
    }
    if (sourcePrefix.length > 0 && !markdown.startsWith(sourcePrefix, site.to)) {
      return null;
    }
    replacements.push({
      from: site.to,
      to: site.to + sourcePrefix.length,
      insert: targetPrefix,
    });
  }
  if (replacements.length === 0) {
    return markdown;
  }
  let out = "";
  let position = 0;
  for (const replacement of replacements) {
    if (replacement.from < position) {
      continue;
    }
    out += markdown.slice(position, replacement.from);
    out += replacement.insert;
    position = replacement.to;
  }
  out += markdown.slice(position);
  return out;
}
