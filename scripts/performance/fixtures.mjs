/**
 * @file fixtures.mjs
 * @description 生产浏览器交互测量的固定文档夹具（确定性、无随机、无外部文件）。
 *
 * 设计目标：
 * - 短文：验证最小文档下的真实输入路径与首中尾定位；
 * - 3k 混合文档：约 3,000+ 行，混合中/英/日文、emoji、列表、代码块、表格；
 * - 更长混合文档：约 6,000+ 行，覆盖超过 3k 的长文编辑与滚动布局。
 *
 * 夹具只用于测量脚本，不进入产品运行路径；每次调用按固定规则重新生成，
 * 因此 output JSON 中只记录结构化规模（字符数/行数），不把整篇文档写进结果。
 */

/** 短文档：6 行左右，可分别定位开头/中间/末尾。 */
const SHORT_MARKDOWN = `# 短文输入测量

这是一段用于生产浏览器输入延迟测量的短文，mixed short text with 中文 and English.
第二段包含 emoji 🙂 与标点，用来覆盖组合输入路径。

- 列表项一
- 列表项二
`;

/**
 * 生成固定混合文档。
 * @param {number} sections 章节数量；每章至少 6 行（标题/空行/段落/空行/列表/空行）。
 * @returns {string}
 */
export function createMixedDocument(sections) {
  const blocks = [];
  for (let index = 0; index < sections; index += 1) {
    const id = String(index).padStart(4, "0");
    blocks.push(`## Section ${id}`, "");
    blocks.push(
      `English paragraph ${id} with 中文内容、日本語のテキスト、emoji 🙂 and \`inline ${id}\`.`,
      "",
    );
    blocks.push(`- list item ${id} — 混合列表内容`, "");
    if (index % 25 === 0) {
      blocks.push(
        "```ts",
        `const metric_${id}: number = ${index};`,
        `console.log("混合代码块 ${id}", metric_${id});`,
        "```",
        "",
      );
    }
    if (index % 50 === 0) {
      blocks.push(
        "| 列 A | 列 B | 列 C |",
        "| :--- | :---: | ---: |",
        `| 行 ${id} | mixed | ${index} |`,
        "",
      );
    }
  }
  return `${blocks.join("\n")}\n`;
}

/** 生成结果中的规模字段（行数按去掉末尾换行后的行数计）。 */
function describeFixture(id, label, description, markdown) {
  return {
    id,
    label,
    description,
    markdown,
    characters: [...markdown].length,
    lines: markdown.replace(/\n$/u, "").split("\n").length,
  };
}

/** 全部固定文档夹具（按测量顺序返回）。 */
export function buildFixtures() {
  return [
    describeFixture("short", "短文", "短文档输入基线", SHORT_MARKDOWN),
    describeFixture(
      "mixed-3k",
      "3k 混合文档",
      "500 个章节的混合中英日文长文",
      createMixedDocument(500),
    ),
    describeFixture(
      "mixed-long",
      "更长混合文档",
      "1000 个章节的混合中英日文长文",
      createMixedDocument(1000),
    ),
  ];
}

/** 按 id 列表选择夹具；未知 id 显式报错，避免静默漏测。 */
export function selectFixtures(ids) {
  const all = buildFixtures();
  const byId = new Map(all.map((fixture) => [fixture.id, fixture]));
  return ids.map((id) => {
    const fixture = byId.get(id);
    if (!fixture) {
      throw new Error(`未知测量文档夹具：${id}（可选：${[...byId.keys()].join(", ")}）`);
    }
    return fixture;
  });
}

/**
 * 真实输入样本字符：混合 ASCII、中文、日文、emoji 与标点。
 * 同时覆盖 `keyboard.type`（可打印 ASCII 按键）与 `keyboard.insertText`（IME/emoji）。
 */
export const INPUT_CHARACTERS = [
  "x",
  "中",
  "文",
  "日",
  "本",
  "🙂",
  "a",
  "b",
  "1",
  "!",
  " ",
  "测",
  "试",
  "e",
  "d",
  "i",
  "t",
  "好",
  "k",
  "。",
  "?",
  "z",
  "m",
  "q",
];
