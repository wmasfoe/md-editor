import { readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));

// Use the workspace package that declares Marked, even with pnpm's isolated linker.
const requireFromCompiler = createRequire(join(REPO_ROOT, "packages/compiler/package.json"));
const { marked } = requireFromCompiler("marked");
const { characterEntities } = requireFromCompiler("character-entities");
const ENTRY_FILES = ["index.md", "README.md"];

function decodeEntities(text) {
  return text.replace(/&(?:#(\d+)|#x([\da-f]+)|([a-z][\da-z]*));/giu, (raw, dec, hex, name) => {
    if (name) return Object.hasOwn(characterEntities, name) ? characterEntities[name] : raw;
    const codePoint = dec ? Number(dec) : Number.parseInt(hex, 16);
    return codePoint > 0 && codePoint <= 0x10ffff && !(codePoint >= 0xd800 && codePoint <= 0xdfff)
      ? String.fromCodePoint(codePoint)
      : "\uFFFD";
  });
}

function headingText(tokens) {
  return tokens
    .map((token) =>
      token.type === "html" ? "" : token.tokens ? headingText(token.tokens) : (token.text ?? ""),
    )
    .join("");
}

function parseMarkdown(source) {
  const anchors = new Set();
  const links = [];
  const headingSlugs = new Set();
  let cursor = 0;
  marked.walkTokens(marked.lexer(source), (token) => {
    if (token.type === "heading") {
      // GitHub slugs use the visible heading, including Unicode letters and literal underscores.
      const base = decodeEntities(headingText(token.tokens))
        .trim()
        .toLowerCase()
        .replace(/[^\p{L}\p{M}\p{N}_ -]/gu, "")
        .replaceAll(" ", "-");
      let slug = base;
      for (let suffix = 1; headingSlugs.has(slug); suffix += 1) slug = `${base}-${suffix}`;
      headingSlugs.add(slug);
      anchors.add(slug);
    }
    if (!["link", "image", "html"].includes(token.type)) return;
    // A link inside a quoted line may have its block prefix stripped by the lexer.
    const offset = source.indexOf(token.raw, cursor);
    if (offset !== -1) cursor = offset + token.raw.length;
    const line = source.slice(0, offset === -1 ? cursor : offset).split("\n").length;
    if (token.type !== "html") {
      links.push({ line, href: decodeEntities(token.href) });
      return;
    }
    // Inspect actual HTML tokens rather than tags inside code fences, inline code or comments.
    const html = token.text.replace(/<!--[\s\S]*?-->/gu, "");
    for (const tag of html.matchAll(/<([a-z][\w-]*)(?:\s+((?:"[^"]*"|'[^']*'|[^'">])*))?>/giu)) {
      for (const attr of (tag[2] ?? "").matchAll(
        /(?:^|\s)([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>\x60]+))/gu,
      )) {
        const key = attr[1].toLowerCase();
        const value = decodeEntities(attr[2] ?? attr[3] ?? attr[4]);
        if (key === "id" || (key === "name" && tag[1].toLowerCase() === "a")) {
          anchors.add(value);
        } else if (key === "href" || key === "src") {
          links.push({ line, href: value });
        }
      }
    }
  });
  return { anchors, links };
}

function walk(root) {
  return readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    const file = join(root, entry.name);
    return entry.isDirectory() ? walk(file) : entry.isFile() ? [file] : [];
  });
}

function targetType(target) {
  const stat = statSync(target, { throwIfNoEntry: false });
  if (stat?.isFile()) return "file";
  if (stat?.isDirectory()) return "directory";
  return undefined;
}

function entryFile(directory) {
  return ENTRY_FILES.map((name) => join(directory, name)).find(
    (file) => targetType(file) === "file",
  );
}

function ownerIndex(file, docs) {
  let directory = dirname(file);
  // A directory entry needs a listing from its parent, never from itself.
  if (entryFile(directory) === file) {
    if (directory === docs) return undefined;
    directory = dirname(directory);
  }
  while (true) {
    const entry = entryFile(directory);
    if (entry || directory === docs) return entry;
    directory = dirname(directory);
  }
}

function repositoryPath(root, file) {
  return relative(root, file).split(sep).join("/");
}

function isWithin(root, candidate) {
  const path = relative(root, candidate);
  return path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

/** Validate local Markdown links and list each document under its owning index or README. */
export function checkNavigation(directory = REPO_ROOT) {
  const root = resolve(directory);
  const docs = join(root, "docs");
  const files = walk(docs);
  const markdown = files.filter((file) => extname(file).toLowerCase() === ".md");
  const parseCache = new Map();
  const edges = new Map();
  const problems = [];
  const parse = (file) => {
    if (!parseCache.has(file)) {
      parseCache.set(file, parseMarkdown(readFileSync(file, "utf8")));
    }
    return parseCache.get(file);
  };
  const rootIndex = join(docs, "index.md");
  const report = (file, line, message) =>
    problems.push(`${repositoryPath(root, file)}:${line} ${message}`);
  if (targetType(rootIndex) !== "file") report(rootIndex, 1, "缺少文档根索引");
  for (const file of markdown) {
    const targets = new Set();
    edges.set(file, targets);
    for (const { href, line } of parse(file).links) {
      if (!href || /^(?:[a-z][a-z\d+.-]*:|\/)/iu.test(href)) continue;
      const hash = href.indexOf("#");
      const rawPath = (hash === -1 ? href : href.slice(0, hash)).split("?")[0];
      let anchor;
      let target;
      try {
        anchor = hash === -1 ? "" : decodeURIComponent(href.slice(hash + 1));
        target = rawPath ? resolve(dirname(file), decodeURIComponent(rawPath)) : file;
      } catch {
        report(file, line, `无法解码链接 ${href}`);
        continue;
      }
      if (!isWithin(root, target)) {
        report(file, line, `链接超出仓库 ${href}`);
        continue;
      }
      const type = targetType(target);
      if (!type) {
        report(file, line, `找不到链接目标 ${href}`);
        continue;
      }
      const linkedDocument = type === "directory" ? entryFile(target) : target;
      if (linkedDocument) targets.add(linkedDocument);
      if (anchor && linkedDocument && extname(linkedDocument).toLowerCase() === ".md") {
        if (!parse(linkedDocument).anchors.has(anchor)) {
          report(file, line, `找不到标题或 HTML 锚点 ${href}`);
        }
      }
    }
  }
  for (const file of markdown) {
    if (file === rootIndex) continue;
    const owner = ownerIndex(file, docs);
    if (!owner || !edges.get(owner)?.has(file)) {
      report(owner ?? rootIndex, 1, `索引漏列 ${repositoryPath(root, file)}`);
    }
  }

  // Attachments can be found through a document's link; they need no top-level listing.
  const reachable = new Set([rootIndex]);
  const pending = [rootIndex];
  for (let index = 0; index < pending.length; index += 1) {
    for (const target of edges.get(pending[index]) ?? []) {
      if (reachable.has(target)) continue;
      reachable.add(target);
      pending.push(target);
    }
  }
  for (const file of files) {
    if (!reachable.has(file) && extname(file).toLowerCase() !== ".md") {
      report(
        ownerIndex(file, docs) ?? rootIndex,
        1,
        `文档入口无法到达附件 ${repositoryPath(root, file)}`,
      );
    }
  }
  return {
    problems,
    files: files.length,
    markdown: markdown.length,
    reachable: files.filter((file) => reachable.has(file)).length,
  };
}
