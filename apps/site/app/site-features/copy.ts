/**
 * 站内功能展区文案与演示数据。
 * 中文仅在 locale 以 zh 开头时启用，其余语言统一走英文，避免引入共享 i18n 文件。
 */

export type SiteFeaturesUiLocale = "zh" | "en";

export interface SiteFeaturesArticle {
  readonly filename: string;
  readonly title: string;
  readonly source: string;
  readonly quote: string;
  readonly paragraph: string;
  readonly list: readonly string[];
}

export interface SiteFeaturesDetailItem {
  readonly id: "search" | "outline" | "focus" | "table";
  readonly index: string;
  readonly title: string;
  readonly description: string;
}

export interface SiteFeaturesDetailVisuals {
  readonly search: {
    readonly query: string;
    readonly meta: string;
    readonly shortcut: string;
    readonly results: readonly {
      readonly file: string;
      readonly line: string;
      readonly prefix: string;
      readonly hit: string;
      readonly suffix: string;
    }[];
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
    readonly label: string;
    readonly state: string;
    readonly paragraphs: readonly { readonly text: string; readonly active?: boolean }[];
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

export interface SiteFeaturesAiDraft {
  readonly initialText: string;
  readonly polishEdits: readonly { readonly from: string; readonly to: string }[];
  readonly continuationText: string;
}

export interface SiteFeaturesCopy {
  readonly locale: SiteFeaturesUiLocale;
  readonly article: SiteFeaturesArticle;
  readonly sections: {
    readonly features: {
      readonly eyebrow: string;
      readonly title: string;
      readonly lead: string;
      readonly previewTab: string;
      readonly sourceTab: string;
      readonly toggleAria: string;
      readonly previewNote: string;
      readonly sourceNote: string;
      readonly previewAria: string;
      readonly sourceAria: string;
    };
    readonly details: {
      readonly eyebrow: string;
      readonly title: string;
      readonly lead: string;
      readonly footnote: string;
      readonly items: readonly SiteFeaturesDetailItem[];
      readonly visuals: SiteFeaturesDetailVisuals;
    };
    readonly preview: {
      readonly eyebrow: string;
      readonly title: string;
      readonly lead: string;
      readonly ariaLabel: string;
      readonly themePrefix: string;
      readonly themeAria: string;
      readonly themes: { readonly paper: string; readonly charcoal: string };
      readonly isolationNote: string;
      readonly excerptNote: string;
      readonly partialMark: string;
    };
    readonly mdx: {
      readonly eyebrow: string;
      readonly title: string;
      readonly lead: string;
      readonly ariaLabel: string;
      readonly filename: string;
      readonly sourceLabel: string;
      readonly effectLabel: string;
      readonly rendered: {
        readonly heading: string;
        readonly paragraph: string;
        readonly calloutTitle: string;
        readonly calloutBody: string;
      };
    };
    readonly ai: {
      readonly eyebrow: string;
      readonly title: string;
      readonly lead: string;
      readonly ariaLabel: string;
      readonly editorLabel: string;
      readonly editorAria: string;
      readonly polishButton: string;
      readonly continueButton: string;
      readonly resetButton: string;
      readonly suggestionLabels: { readonly polish: string; readonly continue: string };
      readonly acceptKey: string;
      readonly acceptHint: string;
      readonly dismissKey: string;
      readonly dismissHint: string;
      readonly acceptButton: string;
      readonly dismissButton: string;
      readonly modesLabel: string;
      readonly modesAria: string;
      readonly modes: {
        readonly local: {
          readonly label: string;
          readonly tag: string;
          readonly description: string;
        };
        readonly cloud: {
          readonly label: string;
          readonly tag: string;
          readonly description: string;
        };
      };
      readonly status: {
        readonly idle: string;
        readonly suggesting: string;
        readonly accepted: string;
        readonly dismissed: string;
        readonly clean: string;
      };
      readonly focusNote: string;
      readonly draft: SiteFeaturesAiDraft;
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
    source: [
      "# 桌上的清晨",
      "",
      "> 写字不是把脑子里的句子搬出来，而是把它们想清楚。",
      "",
      "桌面只留一扇窗，纸色偏暖。光标停在第一行，其余的都先放下。",
      "",
      "- 先写一句真的",
      "- 再删掉多余的字",
      "- 最后，把标点放回该在的位置",
    ].join("\n"),
    quote: "写字不是把脑子里的句子搬出来，而是把它们想清楚。",
    paragraph: "桌面只留一扇窗，纸色偏暖。光标停在第一行，其余的都先放下。",
    list: ["先写一句真的", "再删掉多余的字", "最后，把标点放回该在的位置"],
  },
  sections: {
    features: {
      eyebrow: "写作",
      title: "从清晨，到深夜。",
      lead: "一张纸，从第一句写到最后一页。源码与排版，随时切换。",
      previewTab: "即时排版",
      sourceTab: "Markdown 源码",
      toggleAria: "切换 Markdown 源码与即时排版",
      previewNote: "同一篇文稿，直接看排版。",
      sourceNote: "同一篇文稿，保留每个标记。",
      previewAria: "即时排版预览",
      sourceAria: "Markdown 源码视图",
    },
    details: {
      eyebrow: "细节",
      title: "日常用得上的，都在手边。",
      lead: "搜索、大纲、专注、表格，已经发布，打开就能用。",
      footnote: "还有代码高亮、LaTeX 公式、Mermaid 图表与 MDX 组件。",
      items: [
        {
          id: "search",
          index: "01",
          title: "搜索",
          description: "在长文里找，也在整个工作区里找。结果按文件分组，点击直接跳到那一行。",
        },
        {
          id: "outline",
          index: "02",
          title: "大纲",
          description: "标题层级收在一列。光标走到哪里，大纲就停在哪里。",
        },
        {
          id: "focus",
          index: "03",
          title: "专注",
          description: "只留下正在写的段落。相邻文字退后一点，眼睛不用来回找。",
        },
        {
          id: "table",
          index: "04",
          title: "表格",
          description: "直接在纸面上改单元格。Tab 移到下一格，表格末尾按 Enter 继续写正文。",
        },
      ],
      visuals: {
        search: {
          query: "晨光",
          meta: "工作区 · 2 个结果",
          shortcut: "⌘K",
          results: [
            {
              file: "清晨笔记.md",
              line: "第 4 行",
              prefix: "桌上的",
              hit: "晨光",
              suffix: "落在纸面。",
            },
            {
              file: "归档/2026.md",
              line: "第 12 行",
              prefix: "清晨的",
              hit: "晨光",
              suffix: "刚刚进来。",
            },
          ],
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
          label: "专注模式",
          state: "已开启",
          paragraphs: [
            { text: "桌面只留一扇窗，纸色偏暖。" },
            { text: "光标停在第一行，其余的都先放下。", active: true },
            { text: "写累了就停一下，回头看这一句。" },
          ],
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
      eyebrow: "主题",
      title: "同一篇，换一张纸。",
      lead: "截取同一篇文章的开头。切换预览主题，页面本身不变。",
      ariaLabel: "同篇文章主题局部预览",
      themePrefix: "预览主题",
      themeAria: "选择预览主题",
      themes: { paper: "宣纸", charcoal: "炭焙" },
      isolationNote: "柔底隔离 · 不改页面主题",
      excerptNote: "文章局部预览",
      partialMark: "……",
    },
    mdx: {
      eyebrow: "MDX",
      title: "写到组件，也还是同一篇。",
      lead: "左边是源码，右边是效果。标题、正文与组件共用一份文件。",
      ariaLabel: "MDX 组件源码与效果对照",
      filename: "architecture.mdx",
      sourceLabel: "源码",
      effectLabel: "效果",
      rendered: {
        heading: "架构手记",
        paragraph: "在同一篇 Markdown 里写组件，不必离开书写流。",
        calloutTitle: "本地优先",
        calloutBody: "文档与组件都留在磁盘上，源码始终可还原。",
      },
    },
    ai: {
      eyebrow: "AI",
      title: "润色，接着写下去。",
      lead: "建议只出现在该出现的地方。Tab 采纳，Esc 忽略；点进正文之前，键盘不会被打断。",
      ariaLabel: "AI 润色与续写交互演示",
      editorLabel: "示例文稿 · 清晨笔记.md",
      editorAria: "AI 演示正文",
      polishButton: "润色",
      continueButton: "续写",
      resetButton: "重置",
      suggestionLabels: { polish: "润色建议", continue: "续写建议" },
      acceptKey: "Tab",
      acceptHint: "采纳",
      dismissKey: "Esc",
      dismissHint: "忽略",
      acceptButton: "采纳建议",
      dismissButton: "忽略建议",
      modesLabel: "运行位置",
      modesAria: "选择 AI 运行位置",
      modes: {
        local: {
          label: "本地",
          tag: "不联网",
          description: "模型在本机运行，文稿不出设备，断网也能用。",
        },
        cloud: {
          label: "云端",
          tag: "需配置",
          description: "请求发往你配置的模型服务，地址与 API Key 由你填写。",
        },
      },
      status: {
        idle: "点进正文，选择润色或续写。",
        suggesting: "建议已准备好。在正文里按 Tab 采纳，或按 Esc 忽略。",
        accepted: "已采纳，光标留在原处。",
        dismissed: "已忽略，继续写就好。",
        clean: "这段文字已经很顺了。",
      },
      focusNote: "没有自动聚焦，也不会在滚动时抢焦点。",
      draft: {
        initialText: "清晨的桌面很安静，我想把昨天没写完的句子接下来继续写下去。",
        polishEdits: [
          { from: "很安静，我想", to: "很安静。我想" },
          { from: "句子接下来继续写下去", to: "句子，接着写下去" },
        ],
        continuationText: "窗外的光落在纸上，字也慢慢稳了下来。",
      },
    },
  },
};

const EN_COPY: SiteFeaturesCopy = {
  locale: "en",
  article: {
    filename: "morning-notes.md",
    title: "Morning on the Desk",
    source: [
      "# Morning on the Desk",
      "",
      "> Writing is less about copying thoughts down and more about finding out what they are.",
      "",
      "One window, warm paper, cursor on the first line. Everything else can wait.",
      "",
      "- Write one true sentence",
      "- Cut the words that do not help",
      "- Put the punctuation back where it belongs",
    ].join("\n"),
    quote: "Writing is less about copying thoughts down and more about finding out what they are.",
    paragraph: "One window, warm paper, cursor on the first line. Everything else can wait.",
    list: [
      "Write one true sentence",
      "Cut the words that do not help",
      "Put the punctuation back where it belongs",
    ],
  },
  sections: {
    features: {
      eyebrow: "Writing",
      title: "From morning light to late night.",
      lead: "One page, from the first sentence to the last. Switch between source and typeset view whenever you like.",
      previewTab: "Typeset",
      sourceTab: "Markdown source",
      toggleAria: "Switch between Markdown source and typeset view",
      previewNote: "The same draft, set in type.",
      sourceNote: "The same draft, every marker intact.",
      previewAria: "Typeset preview",
      sourceAria: "Markdown source view",
    },
    details: {
      eyebrow: "Details",
      title: "The everyday details, close at hand.",
      lead: "Search, outline, focus, and tables are already shipped and ready when you open a file.",
      footnote:
        "Also included: code highlighting, LaTeX math, Mermaid diagrams, and MDX components.",
      items: [
        {
          id: "search",
          index: "01",
          title: "Search",
          description:
            "Find text in a long document or across the workspace. Results group by file and jump straight to the line.",
        },
        {
          id: "outline",
          index: "02",
          title: "Outline",
          description: "Headings stay in one quiet column, following the cursor as you write.",
        },
        {
          id: "focus",
          index: "03",
          title: "Focus",
          description:
            "Only the paragraph you are writing stays in full ink. Nearby lines recede so your eyes can rest.",
        },
        {
          id: "table",
          index: "04",
          title: "Tables",
          description:
            "Edit cells on the paper itself. Tab moves to the next cell; Enter at the end returns to prose.",
        },
      ],
      visuals: {
        search: {
          query: "morning light",
          meta: "Workspace · 2 results",
          shortcut: "⌘K",
          results: [
            {
              file: "morning-notes.md",
              line: "Line 4",
              prefix: "The ",
              hit: "morning light",
              suffix: " lands on the page.",
            },
            {
              file: "archive/2026.md",
              line: "Line 12",
              prefix: "First ",
              hit: "morning light",
              suffix: " came through the window.",
            },
          ],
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
          label: "Focus mode",
          state: "On",
          paragraphs: [
            { text: "One window, warm paper, cursor on the first line." },
            { text: "Everything else can wait.", active: true },
            { text: "Pause when the sentence needs room to breathe." },
          ],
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
      eyebrow: "Themes",
      title: "Same page, different paper.",
      lead: "A partial preview of the same article. Switch the preview theme here; the rest of the page stays put.",
      ariaLabel: "Partial article preview in the real themes",
      themePrefix: "Preview theme",
      themeAria: "Select preview theme",
      themes: { paper: "Paper", charcoal: "Charcoal" },
      isolationNote: "Isolated frame · page theme unchanged",
      excerptNote: "Partial article preview",
      partialMark: "…",
    },
    mdx: {
      eyebrow: "MDX",
      title: "Components live in the same page.",
      lead: "Source on the left, rendered on the right. Headings, prose, and components share one file.",
      ariaLabel: "MDX component source and rendered comparison",
      filename: "architecture.mdx",
      sourceLabel: "Source",
      effectLabel: "Rendered",
      rendered: {
        heading: "Architecture notes",
        paragraph: "Drop components into Markdown without leaving the page.",
        calloutTitle: "Local-first",
        calloutBody: "Documents and components stay on disk. The source is always recoverable.",
      },
    },
    ai: {
      eyebrow: "AI",
      title: "Polish it, then keep going.",
      lead: "Suggestions show up only where they belong. Tab accepts, Esc dismisses; until you enter the draft, your keyboard stays yours.",
      ariaLabel: "AI polish and continuation interaction demo",
      editorLabel: "Sample draft · morning-notes.md",
      editorAria: "AI demo draft",
      polishButton: "Polish",
      continueButton: "Continue",
      resetButton: "Reset",
      suggestionLabels: { polish: "Polish suggestion", continue: "Continuation" },
      acceptKey: "Tab",
      acceptHint: "Accept",
      dismissKey: "Esc",
      dismissHint: "Dismiss",
      acceptButton: "Accept suggestion",
      dismissButton: "Dismiss suggestion",
      modesLabel: "Where it runs",
      modesAria: "Choose where AI runs",
      modes: {
        local: {
          label: "On-device",
          tag: "Offline",
          description: "Models run on this machine. Drafts stay here and work without a network.",
        },
        cloud: {
          label: "Cloud",
          tag: "Requires setup",
          description:
            "Requests go to the model service you configured, with your endpoint and API key.",
        },
      },
      status: {
        idle: "Click into the draft, then choose Polish or Continue.",
        suggesting: "Suggestion ready. In the draft, press Tab to accept or Esc to dismiss.",
        accepted: "Accepted. Focus stays in the draft.",
        dismissed: "Dismissed. Keep writing.",
        clean: "This draft already reads cleanly.",
      },
      focusNote: "No autofocus, and nothing grabs focus while you scroll.",
      draft: {
        initialText:
          "The desk is quiet in the morning, I want to finish the sentence I left unfinished yesterday.",
        polishEdits: [{ from: "morning, I want", to: "morning. I want" }],
        continuationText: "Light falls across the paper, and the words settle into place.",
      },
    },
  },
};

export function getSiteFeaturesCopy(locale: string): SiteFeaturesCopy {
  return resolveSiteFeaturesLocale(locale) === "zh" ? ZH_COPY : EN_COPY;
}
