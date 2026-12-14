import type { MarkedExtension } from "marked";
import { createCommonMarkTabExtension } from "./commonmark-tab-adapter.ts";
import {
  attachTrackerFromTokenizer,
  createCommonMarkNestedLinkExtension,
} from "./commonmark-nested-link-adapter.ts";

/**
 * 创建 CommonMark 0.31.2 Tab (§2.2) 与深层嵌套括号链接 (§6.3/§6.4) 的组合 Marked 扩展。
 */
export function createCommonMarkTabAndLinkExtension(): MarkedExtension {
  return {
    tokenizer: {
      ...createCommonMarkTabExtension(attachTrackerFromTokenizer),
      ...createCommonMarkNestedLinkExtension(),
    },
  };
}
