/**
 * 站内功能展区文案与演示数据。
 * 中文仅在 locale 以 zh 开头时启用，其余语言统一走英文；不引入共享 i18n 文件。
 */

import type { PreviewThemeId } from "./theme-preview-palettes";

export type SiteFeaturesUiLocale = "zh" | "en";

export interface SiteFeaturesArticle {
  readonly filename: string;
  readonly title: string;
  readonly quote: string;
  readonly paragraph: string;
  readonly list: readonly string[];
}

export interface LiveEditorCopy {
  readonly samplesTitle: string;
}

export interface AiShowcaseCopy {
  readonly editorAria: string;
  readonly stageGrammar: string;
  readonly stageContinuation: string;
  readonly statusGrammarReady: string;
  readonly statusContinuationReady: string;
  readonly statusCompleted: string;
  readonly statusDismissed: string;
  readonly acceptButton: string;
  readonly dismissButton: string;
  readonly retriggerButton: string;
  readonly resetButton: string;
  readonly acceptBadge: string;
  readonly dismissBadge: string;
  readonly viewportAbove: string;
  readonly viewportBelow: string;
  readonly viewportLocate: string;
}

export interface SiteFeaturesDetailItem {
  readonly id: "search" | "outline" | "focus" | "table";
  readonly title: string;
  readonly description: string;
}

export interface SiteFeaturesDetailVisuals {
  readonly search: {
    readonly inputAria: string;
    readonly placeholder: string;
    readonly defaultQuery: string;
    readonly workspaceLabel: string;
    readonly resultSummary: string;
    readonly resultSummaryOne: string;
    readonly noResults: string;
    readonly emptyHint: string;
    readonly resultsAria: string;
    readonly previewAria: string;
    readonly lineFormat: string;
    readonly shortcut: string;
  };
  readonly outline: {
    readonly title: string;
    readonly items: readonly {
      readonly label: string;
      readonly level: 1 | 2 | 3;
      readonly active?: boolean;
    }[];
    readonly excerpt: readonly string[];
  };
  readonly focus: {
    readonly ariaLabel: string;
    readonly label: string;
    readonly state: string;
  };
  readonly table: {
    readonly columns: readonly [string, string, string];
    readonly rows: readonly [string, string, string][];
    readonly activeCell: readonly [number, number];
    readonly tabKey: string;
    readonly tabHint: string;
    readonly enterKey: string;
    readonly enterHint: string;
  };
}

export interface SiteFeaturesCopy {
  readonly locale: SiteFeaturesUiLocale;
  readonly article: SiteFeaturesArticle;
  readonly liveEditor: LiveEditorCopy;
  readonly sections: {
    readonly features: {
      readonly title: string;
      readonly lead: string;
      readonly workspaceLabel: string;
      readonly previewTab: string;
      readonly sourceTab: string;
      readonly toggleAria: string;
      readonly wipeHandleAria: string;
    };
    readonly details: {
      readonly title: string;

      readonly items: readonly SiteFeaturesDetailItem[];
      readonly visuals: SiteFeaturesDetailVisuals;
    };
    readonly preview: {
      readonly title: string;
      readonly lead: string;
      readonly ariaLabel: string;
      readonly themeAria: string;
      readonly themes: Readonly<Record<PreviewThemeId, string>>;
    };
    readonly mdx: {
      readonly title: string;
      readonly lead: string;
      readonly ariaLabel: string;
      readonly previewTab: string;
      readonly sourceTab: string;
      readonly toggleAria: string;
      readonly wipeHandleAria: string;
    };
    readonly ai: {
      readonly title: string;
      readonly lead: string;
      readonly ariaLabel: string;
      readonly showcase: AiShowcaseCopy;
    };
  };
}

export function resolveSiteFeaturesLocale(locale: string): SiteFeaturesUiLocale {
  return locale.trim().toLowerCase().startsWith("zh") ? "zh" : "en";
}

const ZH_COPY: SiteFeaturesCopy = {
  locale: "zh",
  article: {
    filename: "清晨笔记.md",
    title: "桌上的清晨",
    quote: "写字不是把脑子里的句子搬出来，而是把它们想清楚。",
    paragraph: "桌面只留一扇窗，纸色偏暖。光标停在第一行，其余的都先放下。",
    list: ["先写一句真的", "再删掉多余的字", "最后，把标点放回该在的位置"],
  },
  liveEditor: {
    samplesTitle: "示例文档",
  },
  sections: {
    features: {
      title: "写下 Markdown，看见排版。",
      lead: "保留 Markdown 的自由，也享受所见即所得的直观。",
      workspaceLabel: "示例文稿",
      previewTab: "即时排版",
      sourceTab: "Markdown 源码",
      toggleAria: "切换 Markdown 源码与即时排版",
      wipeHandleAria: "拖动调整即时排版与 Markdown 源码分屏比例",
    },
    details: {
      title: "日常用得上的，都在手边。",

      items: [
        {
          id: "search",
          title: "搜索",
          description: "在长文里找，也在整个工作区里找。结果按文件分组，点击直接跳到那一行。",
        },
        {
          id: "outline",
          title: "大纲",
          description: "标题层级收在一列。光标走到哪里，大纲就停在哪里。",
        },
        {
          id: "focus",
          title: "专注",
          description: "只留下正在写的段落。相邻文字退后一点，眼睛不用来回找。",
        },
        {
          id: "table",
          title: "表格",
          description: "直接在纸面上改单元格。Tab 移到下一格，表格末尾按 Enter 继续写正文。",
        },
      ],
      visuals: {
        search: {
          inputAria: "搜索工作区示例文稿",
          placeholder: "搜索示例文稿",
          defaultQuery: "文字",
          workspaceLabel: "工作区",
          resultSummary: "工作区 · {count} 个结果",
          resultSummaryOne: "工作区 · 1 个结果",
          noResults: "没有匹配的内容。",
          emptyHint: "输入关键词，搜索工作区里的文稿。",
          resultsAria: "搜索结果",
          previewAria: "匹配位置预览",
          lineFormat: "第 {line} 行",
          shortcut: "⌘⇧F",
        },
        outline: {
          title: "大纲",
          items: [
            { label: "桌上的清晨", level: 1 },
            { label: "先写一句真的", level: 2, active: true },
            { label: "删掉多余的字", level: 3 },
            { label: "把标点放回去", level: 2 },
          ],
          excerpt: [
            "先写一句真的",
            "桌面只留一扇窗，纸色偏暖。",
            "光标停在第一行，其余的都先放下。",
          ],
        },
        focus: {
          ariaLabel: "专注模式下的真实编辑器",
          label: "专注模式",
          state: "已开启",
        },
        table: {
          columns: ["章节", "状态", "字数"],
          rows: [
            ["开篇", "已写", "128"],
            ["细节", "编辑中", "342"],
            ["收尾", "待写", "0"],
          ],
          activeCell: [1, 1],
          tabKey: "Tab",
          tabHint: "下一格",
          enterKey: "Enter",
          enterHint: "续写正文",
        },
      },
    },
    preview: {
      title: "同一篇，换一张纸。",
      lead: "局部预览。默认跟随站点主题，也可以临时换一张纸。",
      ariaLabel: "同篇文章主题局部预览",
      themeAria: "选择预览主题",
      themes: {
        "paper-light": "宣纸",
        "charcoal-dark": "炭焙",
        "kami-light": "Kami (纸)",
        "night-dark": "Night",
      },
    },
    mdx: {
      title: "写到组件，也还是同一篇。",
      lead: "可直接编辑 MDX 源码，也可在排版视图中编辑组件。",
      ariaLabel: "MDX 组件编辑与源码切换演示",
      previewTab: "效果",
      sourceTab: "源码",
      toggleAria: "切换 MDX 效果与源码",
      wipeHandleAria: "拖动调整 MDX 效果与源码分屏比例",
    },
    ai: {
      title: "润色，接着写下去。",
      lead: "同一篇文稿里，先修病句，再续写下一句。Tab 采纳，Esc 跳过。",
      ariaLabel: "AI 润色与续写交互演示",
      showcase: {
        editorAria: "AI 润色与续写示例文稿",
        stageGrammar: "病句与标点",
        stageContinuation: "行内续写",
        statusGrammarReady: "语病标点待校对",
        statusContinuationReady: "行内续写就绪",
        statusCompleted: "演示完成",
        statusDismissed: "已跳过建议",
        acceptButton: "采纳建议",
        dismissButton: "跳过建议",
        retriggerButton: "重新获取建议",
        resetButton: "重新演示",
        acceptBadge: "采纳",
        dismissBadge: "跳过",
        viewportAbove: "上方建议",
        viewportBelow: "下方建议",
        viewportLocate: "定位",
      },
    },
  },
};

const EN_COPY: SiteFeaturesCopy = {
  locale: "en",
  article: {
    filename: "morning-notes.md",
    title: "Morning on the Desk",
    quote: "Writing is less about copying thoughts down and more about finding out what they are.",
    paragraph: "One window, warm paper, cursor on the first line. Everything else can wait.",
    list: [
      "Write one true sentence",
      "Cut the words that do not help",
      "Put the punctuation back where it belongs",
    ],
  },
  liveEditor: {
    samplesTitle: "Samples",
  },
  sections: {
    features: {
      title: "Write Markdown. See it typeset.",
      lead: "Keep the freedom of Markdown and the clarity of seeing exactly what you write.",
      workspaceLabel: "Sample draft",
      previewTab: "Typeset",
      sourceTab: "Markdown source",
      toggleAria: "Switch between Markdown source and typeset view",
      wipeHandleAria: "Drag to adjust typeset and Markdown source split",
    },
    details: {
      title: "The everyday details, close at hand.",

      items: [
        {
          id: "search",
          title: "Search",
          description:
            "Find text in a long document or across the workspace. Results group by file and jump straight to the line.",
        },
        {
          id: "outline",
          title: "Outline",
          description: "Headings stay in one quiet column, following the cursor as you write.",
        },
        {
          id: "focus",
          title: "Focus",
          description:
            "Only the paragraph you are writing stays in full ink. Nearby lines recede so your eyes can rest.",
        },
        {
          id: "table",
          title: "Tables",
          description:
            "Edit cells on the paper itself. Tab moves to the next cell; Enter at the end returns to prose.",
        },
      ],
      visuals: {
        search: {
          inputAria: "Search the sample workspace",
          placeholder: "Search sample files",
          defaultQuery: "words",
          workspaceLabel: "Workspace",
          resultSummary: "Workspace · {count} results",
          resultSummaryOne: "Workspace · 1 result",
          noResults: "No matches.",
          emptyHint: "Type a query to search the sample workspace.",
          resultsAria: "Search results",
          previewAria: "Match location preview",
          lineFormat: "Line {line}",
          shortcut: "⌘⇧F",
        },
        outline: {
          title: "Outline",
          items: [
            { label: "Morning on the Desk", level: 1 },
            { label: "Write one true sentence", level: 2, active: true },
            { label: "Cut the words that do not help", level: 3 },
            { label: "Put the punctuation back", level: 2 },
          ],
          excerpt: [
            "Write one true sentence",
            "One window, warm paper, cursor on the first line.",
            "Everything else can wait.",
          ],
        },
        focus: {
          ariaLabel: "Real editor with focus mode enabled",
          label: "Focus mode",
          state: "On",
        },
        table: {
          columns: ["Section", "Status", "Words"],
          rows: [
            ["Opening", "Done", "128"],
            ["Details", "Editing", "342"],
            ["Closing", "Todo", "0"],
          ],
          activeCell: [1, 1],
          tabKey: "Tab",
          tabHint: "Next cell",
          enterKey: "Enter",
          enterHint: "Back to prose",
        },
      },
    },
    preview: {
      title: "Same page, different paper.",
      lead: "A local preview. Follows the site theme, or switch it here for a moment.",
      ariaLabel: "Partial article preview in the real themes",
      themeAria: "Select preview theme",
      themes: {
        "paper-light": "Paper",
        "charcoal-dark": "Charcoal",
        "kami-light": "Kami (Paper)",
        "night-dark": "Night",
      },
    },
    mdx: {
      title: "Components live in the same page.",
      lead: "Edit the MDX source or work directly with components in the rendered view.",
      ariaLabel: "MDX component editing and source toggle demo",
      previewTab: "Rendered",
      sourceTab: "Source",
      toggleAria: "Switch MDX rendered view and source",
      wipeHandleAria: "Drag to adjust MDX rendered and source split",
    },
    ai: {
      title: "Polish it, then keep going.",
      lead: "Fix a sentence, then continue the next one in the same draft. Tab accepts, Esc skips.",
      ariaLabel: "AI polish and continuation interaction demo",
      showcase: {
        editorAria: "AI polish and continuation sample draft",
        stageGrammar: "Grammar & punctuation",
        stageContinuation: "Inline continuation",
        statusGrammarReady: "Review suggestions ready",
        statusContinuationReady: "Ghost text ready",
        statusCompleted: "Demo complete",
        statusDismissed: "Suggestions dismissed",
        acceptButton: "Accept suggestion",
        dismissButton: "Skip suggestion",
        retriggerButton: "Show suggestions again",
        resetButton: "Replay demo",
        acceptBadge: "Accept",
        dismissBadge: "Skip",
        viewportAbove: "Suggestion above",
        viewportBelow: "Suggestion below",
        viewportLocate: "Locate",
      },
    },
  },
};

export function getSiteFeaturesCopy(locale: string): SiteFeaturesCopy {
  return resolveSiteFeaturesLocale(locale) === "zh" ? ZH_COPY : EN_COPY;
}
