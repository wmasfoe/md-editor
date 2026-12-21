import { describe, expect, it } from "vitest";
import { formatDictation, type FormatDictationInput } from "../../src/dictation/format-dictation";

const BASE: FormatDictationInput = {
  text: "",
  locale: "zh-CN",
  before: "",
  after: "",
  context: "prose",
};

function input(overrides: Partial<FormatDictationInput>): FormatDictationInput {
  return { ...BASE, ...overrides };
}

interface Case {
  name: string;
  overrides: Partial<FormatDictationInput>;
  expected: string;
}

const NULL_OR_BLANK_CASES: Case[] = [
  { name: "空字符串不写入", overrides: { text: "" }, expected: "" },
  { name: "纯空格不写入", overrides: { text: "   \t " }, expected: "" },
  { name: "纯换行不写入", overrides: { text: "\n\n" }, expected: "" },
  { name: "全角空格不写入", overrides: { text: "\u3000\u3000" }, expected: "" },
];

const CHINESE_PROSE_CASES: Case[] = [
  {
    name: "自然问句（句末语气词“吗”）补全角问号",
    overrides: { text: "明天下午三点开会吗" },
    expected: "明天下午三点开会吗？",
  },
  {
    name: "600ms 停顿处补逗号，完整陈述句末补句号",
    overrides: {
      text: "今天下雨了我们改天再去",
      pauses: [{ offset: 5, ms: 600 }],
    },
    expected: "今天下雨了，我们改天再去。",
  },
  {
    name: "中文短词不补句号",
    overrides: { text: "北京" },
    expected: "北京",
  },
  {
    name: "中文短感谢语不补句号",
    overrides: { text: "谢谢" },
    expected: "谢谢",
  },
  {
    name: "达到完整句长度的陈述补句号",
    overrides: { text: "今天下雨了" },
    expected: "今天下雨了。",
  },
  {
    name: "长停顿且两侧内容完整时升级为句号",
    overrides: {
      text: "今天下雨了我们去公园",
      pauses: [{ offset: 5, ms: 900 }],
    },
    expected: "今天下雨了。我们去公园。",
  },
  {
    name: "长停顿后接续接虚词时仍为逗号",
    overrides: {
      text: "今天下雨了但是我没有带伞",
      pauses: [{ offset: 5, ms: 900 }],
    },
    expected: "今天下雨了，但是我没有带伞。",
  },
  {
    name: "低于可靠阈值的短停顿不插入标点",
    overrides: {
      text: "今天下雨了我们改天再去",
      pauses: [{ offset: 5, ms: 200 }],
    },
    expected: "今天下雨了我们改天再去。",
  },
  {
    name: "已有句末标点不重复追加",
    overrides: { text: "今天下雨了。我们改天再去。" },
    expected: "今天下雨了。我们改天再去。",
  },
  {
    name: "中文环境转换合适的半角逗号与句末句点",
    overrides: { text: "今天下雨了,我们改天再去." },
    expected: "今天下雨了，我们改天再去。",
  },
  {
    name: "中文环境转换问句半角问号",
    overrides: { text: "明天开会吗?" },
    expected: "明天开会吗？",
  },
  {
    name: "句首“为什么”隐含问句",
    overrides: { text: "为什么程序崩溃了" },
    expected: "为什么程序崩溃了？",
  },
  {
    name: "句首“是不是”隐含问句",
    overrides: { text: "是不是要重启" },
    expected: "是不是要重启？",
  },
  {
    name: "句首“什么”隐含问句",
    overrides: { text: "什么原因导致的" },
    expected: "什么原因导致的？",
  },
  {
    name: "句中“什么”不误判为问句（仅描述性陈述）",
    overrides: { text: "我知道什么原因导致的" },
    expected: "我知道什么原因导致的。",
  },
  {
    name: "已含汉语省略号保持克制",
    overrides: { text: "我想想…" },
    expected: "我想想…",
  },
  {
    name: "口述“逗号”“新的一行”等词按普通内容处理，不作命令",
    overrides: { text: "把逗号换成句号然后新的一行" },
    expected: "把逗号换成句号然后新的一行。",
  },
  {
    name: "收尾引号内补句号而不是挂在引号外",
    overrides: { text: "他说“明天见”" },
    expected: "他说“明天见。”",
  },
  {
    name: "成对书名/括号等已有标点不追加",
    overrides: { text: "见附注（三）" },
    expected: "见附注（三）",
  },
  {
    name: "Markdown 强调内的中文正常补句末标点",
    overrides: { text: "这个**重点**很重要" },
    expected: "这个**重点**很重要。",
  },
  {
    name: "emoji 结尾照常补句末标点且不拆 emoji",
    overrides: { text: "今天很开心😀" },
    expected: "今天很开心😀。",
  },
];

const CONTEXT_CASES: Case[] = [
  {
    name: "标题不补句末标点",
    overrides: { context: "heading", text: "明天下午三点开会吗" },
    expected: "明天下午三点开会吗",
  },
  {
    name: "标题不按停顿补逗号",
    overrides: {
      context: "heading",
      text: "今天下雨了我们改天再去",
      pauses: [{ offset: 5, ms: 600 }],
    },
    expected: "今天下雨了我们改天再去",
  },
  {
    name: "标题保留并转换已有半角逗号",
    overrides: { context: "heading", text: "安装,windows" },
    expected: "安装，windows",
  },
  {
    name: "行内片段/列表项不补句末标点",
    overrides: { context: "inline", text: "苹果香蕉" },
    expected: "苹果香蕉",
  },
  {
    name: "行内片段不按停顿补标点",
    overrides: {
      context: "inline",
      text: "苹果香蕉",
      pauses: [{ offset: 2, ms: 600 }],
    },
    expected: "苹果香蕉",
  },
  {
    name: "代码上下文只裁剪首尾空白，不推断标点",
    overrides: { context: "code", text: "  const answer = 42;  " },
    expected: "const answer = 42;",
  },
  {
    name: "代码上下文忽略停顿标点与中英空格",
    overrides: {
      context: "code",
      text: "今天下雨了我们改天再去",
      pauses: [{ offset: 5, ms: 600 }],
    },
    expected: "今天下雨了我们改天再去",
  },
  {
    name: "代码上下文保留内部空格与符号",
    overrides: { context: "code", text: "let x=1; // 注释" },
    expected: "let x=1; // 注释",
  },
];

const ENGLISH_CASES: Case[] = [
  {
    name: "完整英文陈述补半角句号",
    overrides: { locale: "en-US", text: "I like it" },
    expected: "I like it.",
  },
  {
    name: "英文短句词数不足不补句号",
    overrides: { locale: "en-US", text: "Thank you" },
    expected: "Thank you",
  },
  {
    name: "英文两词短语不补句号",
    overrides: { locale: "en-US", text: "Hello world" },
    expected: "Hello world",
  },
  {
    name: "英文句首疑问词补半角问号",
    overrides: { locale: "en-US", text: "how are you" },
    expected: "how are you?",
  },
  {
    name: "英文助动词+主语开头补半角问号",
    overrides: { locale: "en-US", text: "do you like it" },
    expected: "do you like it?",
  },
  {
    name: "英文“Do it now”不误判为问句",
    overrides: { locale: "en-US", text: "Do it now" },
    expected: "Do it now.",
  },
  {
    name: "英文逗号停顿只补半角逗号与空格",
    overrides: {
      locale: "en-US",
      text: "we went home and then we ate",
      pauses: [{ offset: 13, ms: 500 }],
    },
    expected: "we went home, and then we ate.",
  },
  {
    name: "英文长停顿不强行升级为句号（避免小写开头误伤）",
    overrides: {
      locale: "en-US",
      text: "we went home and then we ate",
      pauses: [{ offset: 13, ms: 1200 }],
    },
    expected: "we went home, and then we ate.",
  },
  {
    name: "英文已有半角标点保持原样",
    overrides: { locale: "en-US", text: "Done, next." },
    expected: "Done, next.",
  },
  {
    name: "中文 locale 下的纯英文句子使用英文标点",
    overrides: { locale: "zh-CN", text: "I like it" },
    expected: "I like it.",
  },
  {
    name: "英文 locale 下的中文问句使用半角问号",
    overrides: { locale: "en-US", text: "明天开会吗" },
    expected: "明天开会吗?",
  },
];

const BOUNDARY_AND_SPACING_CASES: Case[] = [
  {
    name: "中文选区前是中文不加空格",
    overrides: { before: "他说", text: "你好" },
    expected: "你好",
  },
  {
    name: "选区前是英文词而新片段是英文词时补前导空格",
    overrides: { before: "I think", locale: "en-US", text: "so" },
    expected: " so",
  },
  {
    name: "选区后以空格开头时不补尾随空格",
    overrides: { after: " world", locale: "en-US", text: "hello" },
    expected: "hello",
  },
  {
    name: "选区前以空格结尾时不补前导空格",
    overrides: { before: "hello ", locale: "en-US", text: "world" },
    expected: "world",
  },
  {
    name: "中文后接英文片段时补前导空格",
    overrides: { before: "你好", text: "hello", locale: "en-US" },
    expected: " hello",
  },
  {
    name: "英文片段后接中文时补尾随空格",
    overrides: { after: "世界", locale: "en-US", text: "hello" },
    expected: "hello ",
  },
  {
    name: "中英之间两侧都补空格",
    overrides: { after: "世界", before: "你好", locale: "en-US", text: "hello" },
    expected: " hello ",
  },
  {
    name: "选区前已有逗号时去掉片段开头重复逗号",
    overrides: { before: "他说，", text: "，你好" },
    expected: "你好",
  },
  {
    name: "选区后已有句号时不补句号",
    overrides: { after: "。", text: "今天下雨了" },
    expected: "今天下雨了",
  },
  {
    name: "选区后已有问号时不补问号",
    overrides: { after: "？", text: "真的吗" },
    expected: "真的吗",
  },
  {
    name: "选区后已有句号且片段末尾也有句号时只去掉片段里的重复标点",
    overrides: { after: "。", text: "今天下雨了。" },
    expected: "今天下雨了",
  },
  {
    name: "句中替换片段不补句号也不塞逗号",
    overrides: { after: "去北京", before: "我", text: "明天" },
    expected: "明天",
  },
  {
    name: "英文前句点后接英文片段补空格",
    overrides: { before: "Hello.", locale: "en-US", text: "Again" },
    expected: " Again",
  },
  {
    name: "英文片段后接后续英文补尾随空格",
    overrides: { after: "World", before: "Hello", locale: "en-US", text: "Again" },
    expected: " Again ",
  },
  {
    name: "中英混排在字母边界补空格",
    overrides: { text: "我用Mac写代码" },
    expected: "我用 Mac 写代码。",
  },
  {
    name: "中英混排在英文前补空格",
    overrides: { text: "打开VS Code" },
    expected: "打开 VS Code",
  },
  {
    name: "中英混排在英文后补空格",
    overrides: { text: "用VS写代码" },
    expected: "用 VS 写代码",
  },
];

const PROTECTED_AND_MIXED_CASES: Case[] = [
  {
    name: "小数版本不动句点也不改数字",
    overrides: { text: "版本2.0.1发布了" },
    expected: "版本2.0.1发布了。",
  },
  {
    name: "时间内部冒号不转换",
    overrides: { text: "下午3:30开会" },
    expected: "下午3:30开会",
  },
  {
    name: "URL 内部半角逗号不转换成全角",
    overrides: { text: "https://example.com/a,b" },
    expected: "https://example.com/a,b",
  },
  {
    name: "邮箱不被改标点",
    overrides: { text: "联系support@example.com" },
    expected: "联系 support@example.com",
  },
  {
    name: "受保护片段内的停顿不插入标点",
    overrides: {
      text: "访问https://example.com/path然后回来",
      pauses: [{ offset: 17, ms: 600 }],
    },
    expected: "访问 https://example.com/path 然后回来。",
  },
  {
    name: "Markdown 链接内部停顿不破坏语法",
    overrides: {
      text: "见[文档](https://a.com/x,y)说明",
      pauses: [{ offset: 16, ms: 600 }],
    },
    expected: "见[文档](https://a.com/x,y)说明。",
  },
  {
    name: "英文词内停顿不插逗号",
    overrides: {
      locale: "en-US",
      text: "helloworld is fine",
      pauses: [{ offset: 5, ms: 600 }],
    },
    expected: "helloworld is fine.",
  },
  {
    name: "逗号旁停顿不重复插入",
    overrides: {
      text: "今天下雨了，我们改天再去。",
      pauses: [{ offset: 6, ms: 600 }],
    },
    expected: "今天下雨了，我们改天再去。",
  },
  {
    name: "末尾标点后越界停顿无效",
    overrides: {
      text: "今天下雨了。",
      pauses: [{ offset: 6, ms: 900 }],
    },
    expected: "今天下雨了。",
  },
  {
    name: "首字以前停顿无效",
    overrides: {
      text: "今天下雨了。",
      pauses: [{ offset: -2, ms: 900 }],
    },
    expected: "今天下雨了。",
  },
  {
    name: "非有限/非数字停顿被忽略",
    overrides: {
      text: "今天下雨了。",
      pauses: [
        { offset: Number.NaN, ms: 600 },
        { offset: 2, ms: Number.POSITIVE_INFINITY },
      ],
    },
    expected: "今天下雨了。",
  },
  {
    name: "乱序停顿仍按偏移定位且不损坏文本",
    overrides: {
      text: "今天下雨了我们改天再去",
      pauses: [
        { offset: 5, ms: 600 },
        { offset: 2, ms: 100 },
        { offset: 99, ms: 900 },
      ],
    },
    expected: "今天下雨了，我们改天再去。",
  },
  {
    name: "同一偏移的重复停顿只插入一次",
    overrides: {
      text: "今天下雨了我们改天再去",
      pauses: [
        { offset: 5, ms: 600 },
        { offset: 5, ms: 400 },
      ],
    },
    expected: "今天下雨了，我们改天再去。",
  },
  {
    name: "英文停顿落在词前空格处仍能正确插入逗号不产生双空格",
    overrides: {
      locale: "en-US",
      text: "we went home and then we ate",
      pauses: [{ offset: 12, ms: 600 }],
    },
    expected: "we went home, and then we ate.",
  },
  {
    name: "中文停顿落在空格前时清理标点后的多余 ASCII 空格",
    overrides: {
      text: "今天下雨了 我们改天再去",
      pauses: [{ offset: 6, ms: 600 }],
    },
    expected: "今天下雨了，我们改天再去。",
  },
  {
    name: "含前导空白的文本偏移按裁剪后的坐标正确映射",
    overrides: {
      text: "  今天下雨了我们改天再去",
      pauses: [{ offset: 7, ms: 600 }],
    },
    expected: "今天下雨了，我们改天再去。",
  },
  {
    name: "Markdown 列表与强调符号不被空格或标点破坏",
    overrides: { text: "这是**重点**" },
    expected: "这是**重点**",
  },
  {
    name: "emoji 旁的停顿被忽略而不拆 emoji",
    overrides: {
      text: "太好了😀我们走吧",
      pauses: [{ offset: 4, ms: 600 }],
    },
    expected: "太好了😀我们走吧。",
  },
];

const TECHNICAL_AND_BOUNDARY_CASES: Case[] = [
  {
    name: "独立版本号不追加句点",
    overrides: { text: "v0.30.1" },
    expected: "v0.30.1",
  },
  {
    name: "版本号内的停顿不插入逗号",
    overrides: { text: "v0.30.1", pauses: [{ offset: 4, ms: 600 }] },
    expected: "v0.30.1",
  },
  {
    name: "带尾版本的短名词不追加句点",
    overrides: { text: "Inkpoint v0.30.1" },
    expected: "Inkpoint v0.30.1",
  },
  {
    name: "带版本号的中文短名词不追加句点",
    overrides: { text: "版本v0.30.1" },
    expected: "版本 v0.30.1",
  },
  {
    name: "独立链接不追加句点",
    overrides: { text: "https://example.com/doc?a=1&b=2" },
    expected: "https://example.com/doc?a=1&b=2",
  },
  {
    name: "独立邮箱不追加句点",
    overrides: { text: "hello+test@example.com" },
    expected: "hello+test@example.com",
  },
  {
    name: "带路径的独立域名不追加句点",
    overrides: { text: "www.example.org/docs/v1.2" },
    expected: "www.example.org/docs/v1.2",
  },
  {
    name: "带路径域名内的停顿不插入逗号",
    overrides: {
      text: "www.example.org/docs/v1.2",
      pauses: [{ offset: 16, ms: 600 }],
    },
    expected: "www.example.org/docs/v1.2",
  },
  {
    name: "独立日期不追加句点",
    overrides: { text: "2026-12-20" },
    expected: "2026-12-20",
  },
  {
    name: "日期内停顿不插入逗号",
    overrides: {
      text: "截止2026-12-20下午五点",
      pauses: [{ offset: 8, ms: 600 }],
    },
    expected: "截止2026-12-20下午五点。",
  },
  {
    name: "独立时间范围不追加句点",
    overrides: { text: "09:00-10:00" },
    expected: "09:00-10:00",
  },
  {
    name: "独立路径不追加句点",
    overrides: { text: "/usr/local/bin" },
    expected: "/usr/local/bin",
  },
  {
    name: "纯小数不追加句点",
    overrides: { text: "3.14" },
    expected: "3.14",
  },
  {
    name: "纯整数不追加句点",
    overrides: { text: "42" },
    expected: "42",
  },
  {
    name: "纯百分数不追加句点",
    overrides: { text: "3.14%" },
    expected: "3.14%",
  },
  {
    name: "完整陈述以百分数结尾时补句号",
    overrides: { text: "增长率是 3.14%" },
    expected: "增长率是 3.14%。",
  },
  {
    name: "完整陈述以数字结尾时补句号",
    overrides: { text: "增长率是100" },
    expected: "增长率是100。",
  },
];

const QUESTION_REGRESSION_CASES: Case[] = [
  {
    name: "句首“几点”识别为自然问句",
    overrides: { text: "几点出发" },
    expected: "几点出发？",
  },
  {
    name: "“A还是B”选择问句识别为问句",
    overrides: { text: "你是坐高铁还是开车" },
    expected: "你是坐高铁还是开车？",
  },
  {
    name: "间接疑问“我知道你在哪里”不误判为问句",
    overrides: { text: "我知道你在哪里" },
    expected: "我知道你在哪里。",
  },
  {
    name: "“会议改到哪一天”识别为问句",
    overrides: { text: "会议改到哪一天" },
    expected: "会议改到哪一天？",
  },
  {
    name: "“我还是坐火车吧”不误判为问句",
    overrides: { text: "我还是坐火车吧" },
    expected: "我还是坐火车吧。",
  },
  {
    name: "“我还没决定要不要去”不误判为问句",
    overrides: { text: "我还没决定要不要去" },
    expected: "我还没决定要不要去。",
  },
  {
    name: "长停顿切句时上一句按问句语气补问号",
    overrides: {
      text: "你有空吗我在楼下等你",
      pauses: [{ offset: 4, ms: 1450 }],
    },
    expected: "你有空吗？我在楼下等你。",
  },
];

const CJK_SPACE_AND_MARKDOWN_CASES: Case[] = [
  {
    name: "正文清理汉字间 ASR 空格噪音",
    overrides: { text: "你 好 世 界" },
    expected: "你好世界",
  },
  {
    name: "正文清理汉字间空格后仍判问句",
    overrides: { text: "你 好 世 界 吗" },
    expected: "你好世界吗？",
  },
  {
    name: "正文清理汉字间空格后仍补句号",
    overrides: { text: "今天 下雨 了" },
    expected: "今天下雨了。",
  },
  {
    name: "标题不清理汉字间空格",
    overrides: { context: "heading", text: "你 好 世 界" },
    expected: "你 好 世 界",
  },
  {
    name: "代码上下文不清理汉字间空格",
    overrides: { context: "code", text: "你 好 世 界" },
    expected: "你 好 世 界",
  },
  {
    name: "行内代码里的汉字间空格不动",
    overrides: { text: "`你 好 世 界`" },
    expected: "`你 好 世 界`",
  },
  {
    name: "Markdown 列表标记后的空格与汉字间空格处理互不干扰",
    overrides: { text: "- 你 好 世 界" },
    expected: "- 你好世界",
  },
  {
    name: "清理汉字间空格时保留中英必要空格",
    overrides: { text: "你 好 Hello 世界" },
    expected: "你好 Hello 世界",
  },
  {
    name: "行尾双空格（Markdown 硬换行）不被当作汉字间空格清理",
    overrides: { text: "你好  \n世界" },
    expected: "你好  \n世界",
  },
  {
    name: "中文标点后的多余 ASCII 空格被清理",
    overrides: { text: "今天下雨了， 我们改天再去" },
    expected: "今天下雨了，我们改天再去。",
  },
  {
    name: "行内代码里标点旁的空格保持原样",
    overrides: { context: "inline", text: "看 `甲， 乙` 和" },
    expected: "看 `甲， 乙` 和",
  },
  {
    name: "标点后的 Markdown 硬换行双空格不被清理",
    overrides: { context: "inline", text: "你好。  \n世界" },
    expected: "你好。  \n世界",
  },
  {
    name: "行内代码跨物理行保留标点旁空格",
    overrides: { context: "inline", text: "看 `甲， 乙\n丙， 丁` 和" },
    expected: "看 `甲， 乙\n丙， 丁` 和",
  },
  {
    name: "不同长度反引号围栏按 CommonMark 匹配并保留内部空格",
    overrides: {
      context: "inline",
      text: "看 ``甲， 乙 ` 丙， 丁\n戊， 己`` 和",
    },
    expected: "看 ``甲， 乙 ` 丙， 丁\n戊， 己`` 和",
  },
  {
    name: "双反引号行内代码内的半角标点不被转换",
    overrides: { context: "inline", text: "看 ``甲, 乙`` 和" },
    expected: "看 ``甲, 乙`` 和",
  },
  {
    name: "双反引号代码内含单反引号时半角标点不被转换",
    overrides: { context: "inline", text: "看 ``甲, `乙.`` 和" },
    expected: "看 ``甲, `乙.`` 和",
  },
  {
    name: "中英混排时保留词间原有空格与中英分隔空格",
    overrides: { text: "我用 Mac 写代码" },
    expected: "我用 Mac 写代码。",
  },
  {
    name: "网址后接中文时补分隔空格且完整句正常加句号",
    overrides: { text: "请访问https://example.cn/api?v=1.2然后继续" },
    expected: "请访问 https://example.cn/api?v=1.2 然后继续。",
  },
  {
    name: "句尾网址保留中文句号克制行为",
    overrides: { text: "请访问 https://example.cn/api?v=1.2" },
    expected: "请访问 https://example.cn/api?v=1.2",
  },
  {
    name: "无空格的句尾网址前补空格且不追加句号",
    overrides: { text: "请访问https://example.cn/api?v=1.2" },
    expected: "请访问 https://example.cn/api?v=1.2",
  },
];

const CLOSED_AND_QUOTE_CASES: Case[] = [
  {
    name: "封闭行内代码整体不追加句号",
    overrides: { text: "运行`npm test`" },
    expected: "运行`npm test`",
  },
  {
    name: "行内代码内停顿不插入标点",
    overrides: {
      text: "运行`npm run test`然后检查结果",
      pauses: [{ offset: 11, ms: 600 }],
    },
    expected: "运行`npm run test`然后检查结果。",
  },
  {
    name: "行内代码内的半角逗号不被转成全角",
    overrides: { text: "看`你好,世界`" },
    expected: "看`你好,世界`",
  },
  {
    name: "封闭 Markdown 链接整体不追加句号",
    overrides: { text: "[文档](https://a.com/x,y)" },
    expected: "[文档](https://a.com/x,y)",
  },
  {
    name: "中文选区前是开引号、后是闭引号时保留模型问号",
    overrides: { before: "她问：“", after: "”", text: "你会来吗？" },
    expected: "你会来吗？",
  },
  {
    name: "闭引号前的无标点问句补问号",
    overrides: { before: "她问：“", after: "”", text: "你会来吗" },
    expected: "你会来吗？",
  },
  {
    name: "英文闭引号前保留模型问号",
    overrides: {
      before: 'She said, "',
      after: '"',
      locale: "en-US",
      text: "are you coming?",
    },
    expected: "are you coming?",
  },
  {
    name: "英文闭引号前的无标点问句补问号",
    overrides: {
      before: 'She asked, "',
      after: '"',
      locale: "en-US",
      text: "are you coming",
    },
    expected: "are you coming?",
  },
];

const HEADING_AND_CONTINUATION_CASES: Case[] = [
  {
    name: "中文标题里的模型句号可克制去掉",
    overrides: { context: "heading", text: "安装说明。" },
    expected: "安装说明",
  },
  {
    name: "英文短标题里的模型句点可克制去掉",
    overrides: { context: "heading", locale: "en-US", text: "Quick start." },
    expected: "Quick start",
  },
  {
    name: "标题里的问号保留",
    overrides: { context: "heading", locale: "en-US", text: "Why?" },
    expected: "Why?",
  },
  {
    name: "标题里的感叹号保留",
    overrides: { context: "heading", locale: "en-US", text: "Wow!" },
    expected: "Wow!",
  },
  {
    name: "标题里的缩写句点保留",
    overrides: { context: "heading", locale: "en-US", text: "e.g." },
    expected: "e.g.",
  },
  {
    name: "中文标题不补问号",
    overrides: { context: "heading", text: "会议改到哪一天" },
    expected: "会议改到哪一天",
  },
  {
    name: "句中插入时去掉模型误给的句末句号",
    overrides: { before: "我在", after: "工作。", text: "北京。" },
    expected: "北京",
  },
  {
    name: "英文句中插入时去掉模型误给的句点",
    overrides: {
      before: "I think",
      after: "work.",
      locale: "en-US",
      text: "now.",
    },
    expected: " now ",
  },
  {
    name: "英文句中插入时补前后空格且不加句点",
    overrides: {
      before: "I think",
      after: "we should go.",
      locale: "en-US",
      text: "so",
    },
    expected: " so ",
  },
];

const BOUNDARY_SYMBOL_REGRESSION_CASES: Case[] = [
  {
    name: "冒号之后的中文括号",
    overrides: { text: "（注意）先保存", before: "步骤如下：" },
    expected: "（注意）先保存。",
  },
  {
    name: "冒号之后的中文引号",
    overrides: { text: "“你好”", before: "他说：" },
    expected: "“你好”",
  },
  {
    name: "冒号后保留问号引号",
    overrides: { text: "“明天开会吗？”", before: "他问：" },
    expected: "“明天开会吗？”",
  },
  {
    name: "保留闭合括号",
    overrides: { text: "请核对（附件）", after: "，再提交。" },
    expected: "请核对（附件）",
  },
  {
    name: "保留闭合引号",
    overrides: { text: "“你好”", after: "，然后离开。" },
    expected: "“你好”",
  },
  {
    name: "标题引号",
    overrides: { text: "《春日》", before: "书名：", context: "inline" },
    expected: "《春日》",
  },
  {
    name: "括号英文",
    overrides: {
      text: "(optional)",
      before: "Note: ",
      after: ", then continue.",
      locale: "en-US",
      context: "inline",
    },
    expected: "(optional)",
  },
  {
    name: "英文双引",
    overrides: {
      text: "“Hello!”",
      before: "She said: ",
      after: ", then left.",
      locale: "en-US",
      context: "inline",
    },
    expected: "“Hello!”",
  },
  {
    name: "引号嵌套",
    overrides: {
      text: "「这本书《你好》」",
      before: "请读：",
      after: "，然后离开。",
      context: "inline",
    },
    expected: "「这本书《你好》」",
  },
  {
    name: "保留问号引号",
    overrides: { text: "“你好吗？”", before: "他说：", after: "，不等回答。" },
    expected: "“你好吗？”",
  },
  {
    name: "相邻同样句号",
    overrides: { text: "你早。", after: "。" },
    expected: "你早",
  },
  {
    name: "相邻同样逗号",
    overrides: { text: "，我们再走", before: "先做好，" },
    expected: "我们再走",
  },
  {
    name: "方括号与反引号",
    overrides: {
      text: "[docs](./readme.md)",
      before: "说明：",
      after: "，接着读。",
      context: "inline",
    },
    expected: "[docs](./readme.md)",
  },
  {
    name: "英文单引号",
    overrides: {
      text: "'hello'",
      before: "Say: ",
      after: ", please.",
      locale: "en-US",
      context: "inline",
    },
    expected: "'hello'",
  },
  {
    name: "中文书名号",
    overrides: {
      text: "《月亮和六便士》",
      before: "我喜欢：",
      after: "。",
      context: "inline",
    },
    expected: "《月亮和六便士》",
  },
  {
    name: "行内代码符号在边界保留",
    overrides: { text: "`npm test`", before: "说明：", after: "，接着读。", context: "inline" },
    expected: "`npm test`",
  },
  {
    name: "引号内感叹号后接逗号不被删除",
    overrides: { text: "“太好了！”", before: "他说：", after: "，然后走了。" },
    expected: "“太好了！”",
  },
  {
    name: "未加引号的语义问号后接逗号不被删除",
    overrides: { text: "真的吗？", after: "，不等回答。" },
    expected: "真的吗？",
  },
  {
    name: "相邻同样感叹号才去重",
    overrides: { text: "太好了！", after: "！" },
    expected: "太好了",
  },
  {
    name: "半角全角逗号边界重复同样去重",
    overrides: { text: "，我们再走", before: "先做好," },
    expected: "我们再走",
  },
  {
    name: "句中插入保留引号内的句号",
    overrides: { text: "他说“北京。”", before: "我在", after: "工作。" },
    expected: "他说“北京。”",
  },
  {
    name: "句中插入保留括号内的句号",
    overrides: { text: "（见附件。）", before: "我在", after: "工作。" },
    expected: "（见附件。）",
  },
  {
    name: "缩写结尾不因边界句号去重被截断",
    overrides: { locale: "en-US", text: "e.g.", after: "." },
    expected: "e.g.",
  },
  {
    name: "省略号不因边界句号去重被截短",
    overrides: { text: "等等...", after: "." },
    expected: "等等...",
  },
  {
    name: "点号开头的隐藏文件名不因边界句号去重被截断",
    overrides: { locale: "en-US", before: "See.", text: ".gitignore" },
    expected: ".gitignore",
  },
  {
    name: "版本号结尾不因边界句号去重被破坏",
    overrides: { locale: "en-US", text: "v1.2.", after: "." },
    expected: "v1.2.",
  },
];

const TECHNICAL_TOKEN_PAUSE_CASES: Case[] = [
  {
    name: "时间中文字后 620ms 停顿仍可断句",
    overrides: {
      text: "今天下午3:30开会我们下周再讨论",
      pauses: [{ offset: 10, ms: 620 }],
    },
    expected: "今天下午3:30开会，我们下周再讨论。",
  },
  {
    name: "时间结尾与下个汉字之间停顿可断句",
    overrides: {
      text: "明天下午3:30我们一起出发",
      pauses: [{ offset: 8, ms: 650 }],
    },
    expected: "明天下午3:30，我们一起出发。",
  },
  {
    name: "时间后 720ms 停顿可断句",
    overrides: {
      text: "请明天3:30到场我们下周再讨论",
      pauses: [{ offset: 9, ms: 720 }],
    },
    expected: "请明天3:30到场，我们下周再讨论。",
  },
  {
    name: "时间后的长停顿按问句语气升级为问号",
    overrides: {
      text: "我们可以周一10:30开会吗我在楼下等你",
      pauses: [{ offset: 14, ms: 1250 }],
    },
    expected: "我们可以周一10:30开会吗？我在楼下等你。",
  },
  {
    name: "小数金额后停顿仍可断句",
    overrides: {
      text: "今天12.50元买的我们下周再讨论",
      pauses: [{ offset: 10, ms: 650 }],
    },
    expected: "今天12.50元买的，我们下周再讨论。",
  },
  {
    name: "版本号后停顿仍可断句",
    overrides: {
      text: "版本号是 v0.30.0今天发布我们下周再讨论",
      pauses: [{ offset: 16, ms: 650 }],
    },
    expected: "版本号是 v0.30.0今天发布，我们下周再讨论。",
  },
  {
    name: "时间后的长停顿按陈述语句升级为句号",
    overrides: {
      text: "今天下午3:30开会我在楼下等你",
      pauses: [{ offset: 10, ms: 1250 }],
    },
    expected: "今天下午3:30开会。我在楼下等你。",
  },
  {
    name: "带空格 URL 后中文停顿可断句",
    overrides: {
      text: "今天在 https://example.com 上见过我们下周再讨论",
      pauses: [{ offset: 27, ms: 650 }],
    },
    expected: "今天在 https://example.com 上见过，我们下周再讨论。",
  },
  {
    name: "直接粘连 URL 后的中文停顿可断句且不吞 URL",
    overrides: {
      text: "今天在 https://example.com上见过我们下周再讨论",
      pauses: [{ offset: 26, ms: 650 }],
    },
    expected: "今天在 https://example.com 上见过，我们下周再讨论。",
  },
  {
    name: "中文后紧邻的相对路径点号保持路径",
    overrides: { text: "请查看./src/index.ts是否存在" },
    expected: "请查看./src/index.ts 是否存在。",
  },
  {
    name: "中文后紧邻的上级相对路径点号保持路径",
    overrides: { text: "请查看../src/index.ts是否存在" },
    expected: "请查看../src/index.ts 是否存在。",
  },
  {
    name: "中文后紧邻的反斜杠相对路径点号保持路径",
    overrides: { text: "请查看.\\src\\index.ts是否存在" },
    expected: "请查看.\\src\\index.ts 是否存在。",
  },
  {
    name: "中文句末半角句点在闭单引号前仍转全角",
    overrides: { text: "他说‘今天下雨了.’" },
    expected: "他说‘今天下雨了。’",
  },
];

const INTERNAL_PAUSE_PROTECTION_CASES: Array<{ name: string; text: string; token: string }> = [
  { name: "时间", text: "今天下午3:30开会", token: "3:30" },
  { name: "小数", text: "今天12.50元买的", token: "12.50" },
  { name: "版本号", text: "版本号是 v0.30.0今天发布", token: "v0.30.0" },
  { name: "日期", text: "日期是2026-12-20下午三点", token: "2026-12-20" },
  {
    name: "URL 路径",
    text: "请访问https://example.com/path然后回来",
    token: "https://example.com/path",
  },
  { name: "邮箱", text: "联系support@example.com然后回复", token: "support@example.com" },
  { name: "相对路径", text: "查看./src/index.ts是否存在", token: "./src/index.ts" },
  { name: "Windows 路径", text: "打开C:\\Users\\a看看", token: "C:\\Users\\a" },
  {
    name: "Markdown 链接",
    text: "见[文档](https://a.com/x,y)说明",
    token: "[文档](https://a.com/x,y)",
  },
  { name: "行内代码", text: "运行`npm run test`然后检查结果", token: "`npm run test`" },
  { name: "加粗", text: "这是**重点内容**很重要", token: "**重点内容**" },
  { name: "删除线", text: "这是~~删除内容~~很重要", token: "~~删除内容~~" },
  { name: "双下划线加粗", text: "这是__重点内容__很重要", token: "__重点内容__" },
  { name: "星号斜体", text: "这是*重点内容*很重要", token: "*重点内容*" },
  { name: "下划线斜体", text: "这是_重点内容_很重要", token: "_重点内容_" },
];

const QUANTITY_CLAUSE_BOUNDARY_CASES: Case[] = [
  {
    name: "数到 10 后 900ms 停顿按独立天状态子句放行",
    overrides: { text: "我数到10天就黑了", pauses: [{ offset: 5, ms: 900 }] },
    expected: "我数到10，天就黑了。",
  },
  {
    name: "我还没有后 900ms 停顿接时间+见独立子句",
    overrides: { text: "我还没有3点见", pauses: [{ offset: 4, ms: 900 }] },
    expected: "我还没有，3点见。",
  },
  {
    name: "下午3|点 650ms 停顿不放行",
    overrides: { text: "下午3点开会我们下周再讨论", pauses: [{ offset: 3, ms: 650 }] },
    expected: "下午3点开会我们下周再讨论。",
  },
  {
    name: "我们下午3|点 660ms 停顿不放行",
    overrides: { text: "我们下午3点开会", pauses: [{ offset: 5, ms: 660 }] },
    expected: "我们下午3点开会。",
  },
  {
    name: "我订了2|辆 650ms 停顿不放行",
    overrides: { text: "我订了2辆车", pauses: [{ offset: 4, ms: 650 }] },
    expected: "我订了2辆车。",
  },
  {
    name: "这件衣服打5|折 650ms 停顿不放行",
    overrides: { text: "这件衣服打5折", pauses: [{ offset: 6, ms: 650 }] },
    expected: "这件衣服打5折。",
  },
  {
    name: "会场在10|层 650ms 停顿不放行",
    overrides: { text: "会场在10层", pauses: [{ offset: 5, ms: 650 }] },
    expected: "会场在10层",
  },
  {
    name: "今天下午3时|30分 620ms 停顿不放行",
    overrides: { text: "今天下午3时30分见", pauses: [{ offset: 6, ms: 620 }] },
    expected: "今天下午3时30分见。",
  },
  {
    name: "今天下午3点|30分 620ms 停顿不放行",
    overrides: { text: "今天下午3点30分见", pauses: [{ offset: 6, ms: 620 }] },
    expected: "今天下午3点30分见。",
  },
  {
    name: "下午3点|半 850ms 停顿不放行",
    overrides: { text: "下午3点半开会", pauses: [{ offset: 4, ms: 850 }] },
    expected: "下午3点半开会。",
  },
  {
    name: "完整时间表达式 3点半 后 590ms 停顿放行",
    overrides: {
      text: "今天下午3点半我们下周再讨论",
      pauses: [{ offset: 7, ms: 590 }],
    },
    expected: "今天下午3点半，我们下周再讨论。",
  },
  {
    name: "提前10|分钟 650ms 停顿不放行",
    overrides: { text: "提前10分钟到场", pauses: [{ offset: 4, ms: 650 }] },
    expected: "提前10分钟到场。",
  },
  {
    name: "一共|3个人 1200ms 停顿不放行",
    overrides: { text: "一共3个人", pauses: [{ offset: 2, ms: 1200 }] },
    expected: "一共3个人",
  },
  {
    name: "数到 10 后 1320ms 停顿按独立天状态子句放行",
    overrides: { text: "我数到10天就黑了", pauses: [{ offset: 5, ms: 1320 }] },
    expected: "我数到10，天就黑了。",
  },
  {
    name: "还要等10|天 1300ms 停顿仍不放行",
    overrides: {
      text: "还要等10天才能出发",
      pauses: [{ offset: 5, ms: 1300 }],
    },
    expected: "还要等10天才能出发。",
  },
  {
    name: "上次是3|天 650ms 停顿不放行",
    overrides: { text: "上次是3天以后", pauses: [{ offset: 4, ms: 650 }] },
    expected: "上次是3天以后。",
  },
  {
    name: "那时我还没有后 1380ms 停顿接时间+见独立子句",
    overrides: { text: "那时我还没有3点见", pauses: [{ offset: 6, ms: 1380 }] },
    expected: "那时我还没有，3点见。",
  },
];

const QUANTITY_INTERNAL_PAUSE_CASES: Array<{ name: string; left: string; right: string }> = [
  { name: "下午3|点", left: "下午3", right: "点开会" },
  { name: "下午3点|半", left: "下午3点", right: "半出发" },
  { name: "上午10点|30分", left: "上午10点", right: "30分集合" },
  { name: "上午10时|30分", left: "上午10时", right: "30分集合" },
  { name: "现在9时30分|10秒", left: "现在9时30分", right: "10秒" },
  { name: "下午2点|一刻", left: "下午2点", right: "一刻再来" },
  { name: "会议在10|层", left: "会议在10", right: "层" },
  { name: "汽车一共有2|辆", left: "汽车一共有2", right: "辆" },
  { name: "这件外套打5|折", left: "这件外套打5", right: "折" },
  { name: "至少提前10|分钟", left: "至少提前10", right: "分钟到场" },
  { name: "请等3|秒", left: "请等3", right: "秒再点" },
  { name: "还要等10|天", left: "还要等10", right: "天才能出发" },
  { name: "总共有|3个名额", left: "总共有", right: "3个名额" },
  { name: "明天3 |点见", left: "明天3", right: " 点见" },
  { name: "明天3时 |30分见", left: "明天3时 ", right: "30分见" },
  { name: "明天3点 |半见", left: "明天3点 ", right: "半见" },
  { name: "明天3点30|分见", left: "明天3点30", right: "分见" },
  { name: "一共|3个人", left: "一共", right: "3个人" },
  { name: "这需要一|个月时间", left: "这需要一", right: "个月时间" },
  { name: "这需要一个|月时间", left: "这需要一个", right: "月时间" },
  { name: "下午3点|整出发", left: "下午3点", right: "整出发" },
  { name: "建议3|种方案", left: "建议3", right: "种方案" },
  { name: "准备2|份文件", left: "准备2", right: "份文件" },
  { name: "加入一|家公司", left: "加入一", right: "家公司" },
];

const ALL_CASES: Case[] = [
  ...NULL_OR_BLANK_CASES,
  ...CHINESE_PROSE_CASES,
  ...CONTEXT_CASES,
  ...ENGLISH_CASES,
  ...BOUNDARY_AND_SPACING_CASES,
  ...PROTECTED_AND_MIXED_CASES,
  ...TECHNICAL_AND_BOUNDARY_CASES,
  ...QUESTION_REGRESSION_CASES,
  ...CJK_SPACE_AND_MARKDOWN_CASES,
  ...CLOSED_AND_QUOTE_CASES,
  ...HEADING_AND_CONTINUATION_CASES,
  ...BOUNDARY_SYMBOL_REGRESSION_CASES,
  ...TECHNICAL_TOKEN_PAUSE_CASES,
  ...QUANTITY_CLAUSE_BOUNDARY_CASES,
];

describe("formatDictation 表驱动行为", () => {
  it.each(ALL_CASES)("$name", ({ overrides, expected }) => {
    expect(formatDictation(input(overrides))).toBe(expected);
  });
});

describe("formatDictation 换行兼容验收", () => {
  it.each([
    {
      name: "CJK 标点后的双空格加物理换行保留实际字节",
      text: "第一行。  \n第二行。",
      expected: "第一行。  \n第二行。",
    },
    {
      name: "CJK 标点后的反斜杠加物理换行保留实际字节",
      text: "第一行。\\\n第二行。",
      expected: "第一行。\\\n第二行。",
    },
    {
      name: "CJK 标点两侧空格的行内代码保持原样",
      text: "看 `甲， 乙` 和。",
      expected: "看 `甲， 乙` 和。",
    },
    {
      name: "跨物理行与不同长度反引号的代码跨度按 CommonMark 保留",
      text: "看 ```甲， 乙\n`` 丙， 丁``` 和。",
      expected: "看 ```甲， 乙\n`` 丙， 丁``` 和。",
    },
    {
      name: "普通段落标点回归",
      text: "今天下雨了， 我们改天再去",
      expected: "今天下雨了，我们改天再去。",
    },
  ])("$name", ({ text, expected }) => {
    const actual = formatDictation(input({ text }));
    expect(actual).toBe(expected);
    // 逐字节比较，防止换行/双空格在后续字符串处理中被 HTML 语义吞掉。
    expect(Buffer.from(actual, "utf8").toString("hex")).toBe(
      Buffer.from(expected, "utf8").toString("hex"),
    );
  });
});

describe("formatDictation 幂等性", () => {
  const idempotentCases = ALL_CASES.filter((item) => {
    // 仅验证“纯文本结果再格式化不变”的场景；首尾拼接空格依赖外部选区，单独验证。
    const result = formatDictation(input(item.overrides));
    return result === result.trim() && result.length > 0;
  });

  it.each(idempotentCases)("重复格式化结果稳定：$name", ({ overrides }) => {
    const first = formatDictation(input(overrides));
    const second = formatDictation(input({ ...overrides, text: first, pauses: [] }));
    expect(second).toBe(first);
  });

  it("带停顿的格式化结果再次格式化不再叠加标点", () => {
    const params = input({
      text: "今天下雨了我们改天再去",
      pauses: [{ offset: 5, ms: 600 }],
    });
    const first = formatDictation(params);
    const second = formatDictation({ ...params, text: first });
    expect(first).toBe("今天下雨了，我们改天再去。");
    expect(second).toBe(first);
  });

  it("边界拼接空格再次格式化保持一致（同一 before/after）", () => {
    const params = input({
      before: "你好",
      after: "世界",
      locale: "en-US",
      text: "hello",
    });
    const first = formatDictation(params);
    const second = formatDictation({ ...params, text: first });
    expect(first).toBe(" hello ");
    expect(second).toBe(first);
  });
});

describe("formatDictation 数量/时间短语内部停顿保真", () => {
  it.each(QUANTITY_INTERNAL_PAUSE_CASES)(
    "$name 在 650/1250ms 停顿下与无停顿结果一致",
    ({ left, right }) => {
      const text = `${left}${right}`;
      const baseline = formatDictation(input({ text }));
      for (const ms of [650, 1250]) {
        const result = formatDictation(input({ text, pauses: [{ offset: left.length, ms }] }));
        expect(result).toBe(baseline);
      }
    },
  );
});

describe("formatDictation 技术串内部停顿保护", () => {
  it.each(INTERNAL_PAUSE_PROTECTION_CASES)(
    "$name 内部任意位置停顿（600/900ms）均不插标点",
    ({ text, token }) => {
      const start = text.indexOf(token);
      const failures: string[] = [];
      for (const context of ["prose", "heading", "inline"] as const) {
        const baseline = formatDictation(input({ text, context }));
        expect(baseline).toContain(token);
        for (let index = start + 1; index < start + token.length; index += 1) {
          for (const ms of [600, 900]) {
            const result = formatDictation(
              input({ text, context, pauses: [{ offset: index, ms }] }),
            );
            if (result !== baseline) {
              failures.push(`${context} offset=${index} ms=${ms} => ${result}`);
            }
          }
        }
      }
      expect(failures).toEqual([]);
    },
  );

  it.each([
    { name: "数字与中文单位粘连", text: "今天12.50元买的", offset: 7 },
    { name: "整数与量词粘连", text: "今天买了3个苹果", offset: 5 },
    { name: "前缀字与数字粘连", text: "这是第3章内容", offset: 3 },
  ])("$name 处不插标点", ({ text, offset }) => {
    for (const context of ["prose", "heading", "inline"] as const) {
      const baseline = formatDictation(input({ text, context }));
      for (const ms of [600, 900]) {
        expect(formatDictation(input({ text, context, pauses: [{ offset, ms }] }))).toBe(baseline);
      }
    }
  });
});

describe("formatDictation 成对符号保真", () => {
  const wrappers: ReadonlyArray<readonly [string, string]> = [
    ["（", "）"],
    ["(", ")"],
    ["“", "”"],
    ["'", "'"],
    ['"', '"'],
    ["「", "」"],
    ["『", "』"],
    ["《", "》"],
    ["[", "]"],
    ["{", "}"],
    ["`", "`"],
    ["**", "**"],
    ["~~", "~~"],
    ["【", "】"],
    ["‘", "’"],
  ];
  const localeMatrix = [
    {
      locale: "zh-CN",
      inners: ["普通内容", "真的吗？", "太好了！"],
      boundaries: [
        { before: "", after: "" },
        { before: "步骤如下：", after: "" },
        { before: "先做好，", after: "" },
        { before: "", after: "，再提交。" },
        { before: "", after: "。结束" },
        { before: "步骤如下：", after: "，再提交。" },
      ],
    },
    {
      locale: "en-US",
      inners: ["plain text", "really?", "great!"],
      boundaries: [
        { before: "", after: "" },
        { before: "Steps: ", after: "" },
        { before: "First, ", after: "" },
        { before: "", after: ", then continue." },
        { before: "", after: ". Done" },
        { before: "Steps: ", after: ", then continue." },
      ],
    },
  ];

  it("15 组外层符号 × 6 种前后标点 × 3 种内文 × 中英 = 540 组合原样保留", () => {
    const failures: string[] = [];
    let total = 0;
    for (const { locale, inners, boundaries } of localeMatrix) {
      for (const [open, close] of wrappers) {
        for (const inner of inners) {
          const wrapped = `${open}${inner}${close}`;
          for (const { before, after } of boundaries) {
            total += 1;
            const result = formatDictation({ ...BASE, locale, before, after, text: wrapped });
            if (result !== wrapped) {
              failures.push(`${locale} ${wrapped} [${before}|${after}] => ${result}`);
            }
          }
        }
      }
    }
    expect(total).toBe(540);
    expect(failures).toEqual([]);
  });
});

describe("formatDictation 运行时异常输入", () => {
  it("text 非字符串时返回空字符串", () => {
    const weird = { ...BASE, text: null as unknown as string };
    expect(formatDictation(weird)).toBe("");
  });

  it("pauses 含 null / 字符串偏移时不抛错且不改变文本", () => {
    const weird = {
      ...BASE,
      text: "今天下雨了。",
      pauses: [
        null as unknown as { offset: number; ms: number },
        { offset: "5" as unknown as number, ms: 600 },
      ],
    };
    expect(formatDictation(weird)).toBe("今天下雨了。");
  });

  it("上下文非法时退化为不追加句末标点（保持克制）", () => {
    const result = formatDictation({
      ...BASE,
      context: "unknown" as unknown as FormatDictationInput["context"],
      text: "今天下雨了我们改天再去",
    });
    expect(result).toBe("今天下雨了我们改天再去");
  });
});

describe("formatDictation 数量/时间复合词误判守卫", () => {
  it.each([
    {
      name: "重点|整体",
      text: "这是重点整体方案",
      offset: 4,
      expected: "这是重点，整体方案。",
    },
    {
      name: "胆小|时间",
      text: "他有些胆小时间久了就好",
      offset: 5,
      expected: "他有些胆小，时间久了就好。",
    },
    {
      name: "这个|月底",
      text: "这个月底前完成",
      offset: 2,
      expected: "这个，月底前完成。",
    },
    {
      name: "重点|本人",
      text: "这是重点本人要注意",
      offset: 4,
      expected: "这是重点，本人要注意。",
    },
  ])("$name 650ms 停顿按普通断句处理", ({ text, offset, expected }) => {
    expect(formatDictation(input({ text, pauses: [{ offset, ms: 650 }] }))).toBe(expected);
  });
});
