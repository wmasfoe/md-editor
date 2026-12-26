import ts from "typescript";

export const CONTRACT_PATH = "scripts/packages/public-contracts.snap";

// 先让 TS 生成声明，保留重载、泛型和推断结果，去掉函数体及实现细节。
// 在原路径上用内存声明重新绑定，复用相同的 workspace/paths/TSX 模块解析。
function bindDeclarations(program) {
  const declarations = new Map();
  const result = program.emit(
    undefined,
    (_file, text, _bom, _error, sources) => {
      if (sources?.length === 1) declarations.set(sources[0].fileName, text);
    },
    undefined,
    true,
  );
  if (result.emitSkipped || result.diagnostics.length) {
    throw new Error(
      result.diagnostics
        .map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"))
        .join("\n") || "未生成公开声明",
    );
  }
  const options = program.getCompilerOptions();
  const host = ts.createCompilerHost(options);
  const read = host.readFile;
  host.readFile = (path) => declarations.get(path) ?? read(path);
  return ts.createProgram(program.getRootFileNames(), options, host);
}

// 不依赖系统 locale。重载的声明顺序影响匹配结果，不能一并排序。
const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const byName = (a, b) => compare(a.name, b.name);
const printer = ts.createPrinter({ removeComments: true, newLine: ts.NewLineKind.LineFeed });

function orderProperties(node) {
  if (!ts.isInterfaceDeclaration(node) && !ts.isTypeLiteralNode(node)) return node;

  // 只移动独立属性签名。计算键可能与具名成员重合，重复键及其他成员保留相对顺序。
  const keys = new Map();
  const counts = new Map();
  for (const member of node.members) {
    const { name } = member;
    if (!name) continue;
    if (ts.isComputedPropertyName(name)) return node;
    const key = ts.isNumericLiteral(name) ? String(Number(name.text)) : name.text;
    counts.set(key, (counts.get(key) ?? 0) + 1);
    if (ts.isPropertySignature(member)) keys.set(member, key);
  }

  const movable = (member) => keys.has(member) && counts.get(keys.get(member)) === 1;
  const members = [
    ...node.members.filter(movable).toSorted((a, b) => compare(keys.get(a), keys.get(b))),
    ...node.members.filter((member) => !movable(member)),
  ];
  if (members.every((member, i) => member === node.members[i])) return node;
  return ts.isInterfaceDeclaration(node)
    ? ts.factory.updateInterfaceDeclaration(
        node,
        node.modifiers,
        node.name,
        node.typeParameters,
        node.heritageClauses,
        members,
      )
    : ts.factory.updateTypeLiteralNode(node, members);
}

function isPrivate(node) {
  return (
    ts.isClassElement(node) &&
    !ts.isConstructorDeclaration(node) &&
    ((node.name && ts.isPrivateIdentifier(node.name)) ||
      ts.getModifiers(node)?.some((m) => m.kind === ts.SyntaxKind.PrivateKeyword))
  );
}

/** 只追踪正式导出及其传递引用。按符号身份去重，递归类型和同名但不同源的类型均可表示。 */
export function describeContracts(program, entries) {
  const declarations = bindDeclarations(program);
  const checker = declarations.getTypeChecker();
  const names = new Map();
  const used = new Set();
  const sections = [];
  const origins = new Map();
  const dependencies = new Map();
  let references;
  const resolveAlias = (symbol) =>
    symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;

  function recordReference(name) {
    references?.add(name);
    return name;
  }

  function reference(symbol) {
    const target = resolveAlias(symbol);
    if (names.has(target)) return recordReference(names.get(target));
    const source = target.declarations?.[0]?.getSourceFile();
    if (!source) throw new Error(`无法解析公开声明：${symbol.name}`);
    // 不展开 TypeScript 标准库或第三方包的内部声明。
    if (
      declarations.isSourceFileDefaultLibrary(source) ||
      declarations.isSourceFileFromExternalLibrary(source)
    ) {
      const specifier = symbol.declarations?.[0];
      const from =
        specifier &&
        ts.findAncestor(specifier, (n) => ts.isImportDeclaration(n) || ts.isExportDeclaration(n));
      if (!from?.moduleSpecifier) return recordReference(symbol.name);
      const imported = `import(${JSON.stringify(from.moduleSpecifier.text)})`;
      // namespace import 的 target.name 是本机绝对文件名，模块说明符本身就是完整引用。
      return recordReference(
        ts.isSourceFile(target.declarations[0]) ? imported : `${imported}.${target.name}`,
      );
    }
    const base = ts.isSourceFile(target.declarations[0]) ? "Module" : target.name;
    let name = base;
    for (let i = 2; used.has(name); i++) name = `${base}_${i}`;
    used.add(name);
    names.set(target, name);
    return recordReference(name);
  }

  function transform(context) {
    function visit(node) {
      if (isPrivate(node)) return undefined;
      if (ts.isStringLiteral(node)) return ts.factory.createStringLiteral(node.text);
      // 解构方式是实现细节，参数类型已经完整描述了调用者必须传入的内容。
      if (
        (ts.isArrayBindingPattern(node) || ts.isObjectBindingPattern(node)) &&
        ts.isParameter(node.parent)
      )
        return ts.factory.createIdentifier("_");

      // 只跟随模块级声明。类型参数、成员及其他局部绑定已在所属声明内。
      if (ts.isIdentifier(node) || ts.isQualifiedName(node) || ts.isImportTypeNode(node)) {
        const ref = ts.isImportTypeNode(node) ? (node.qualifier ?? node.argument.literal) : node;
        const symbol = ref && checker.getSymbolAtLocation(ref);
        const declaration = symbol && resolveAlias(symbol).declarations?.[0];
        if (
          declaration &&
          ((declaration.parent && ts.isSourceFile(declaration.parent)) ||
            ts.isVariableDeclaration(declaration) ||
            ts.isSourceFile(declaration) ||
            symbol.flags & ts.SymbolFlags.Alias)
        ) {
          // 现成的外部 import("pkg").Type 需保留模块名，不能退化成孤立的 Type。
          if (
            ts.isImportTypeNode(node) &&
            declarations.isSourceFileFromExternalLibrary(declaration.getSourceFile())
          ) {
            return ts.visitEachChild(node, visit, context);
          }
          const name = ts.factory.createIdentifier(reference(symbol));
          if (!ts.isImportTypeNode(node)) return name;
          const args = ts.visitNodes(node.typeArguments, visit);
          return node.isTypeOf
            ? ts.factory.createTypeQueryNode(name, args)
            : ts.factory.createTypeReferenceNode(name, args);
        }
      }
      // 先排序再发现引用，使同名类型的消歧也不受属性书写顺序影响。
      return ts.visitEachChild(orderProperties(node), visit, context);
    }
    return (tree) => ts.visitNode(tree, visit);
  }

  function print(node) {
    const result = ts.transform(node, [transform]);
    try {
      const output = printer.printNode(
        ts.EmitHint.Unspecified,
        result.transformed[0],
        node.getSourceFile(),
      );
      if (!ts.isVariableDeclaration(node)) return output;
      const kind =
        node.parent.flags & ts.NodeFlags.Const
          ? "const"
          : node.parent.flags & ts.NodeFlags.Let
            ? "let"
            : "var";
      return `${kind} ${output};`;
    } finally {
      result.dispose();
    }
  }

  function moduleMembers(module) {
    return checker
      .getExportsOfModule(module)
      .toSorted(byName)
      .map((symbol) => {
        const name = reference(symbol);
        return name === symbol.name ? name : `${name} as ${symbol.name}`;
      });
  }

  // 入口直接列出各自的声明。已经由其他入口记录过的符号只写重导出关系。
  const seen = new Set();
  for (const { id, file } of entries.toSorted((a, b) => compare(a.id, b.id))) {
    if (/\/(?:internals|testing)$/u.test(id)) continue;
    const source = declarations.getSourceFile(file);
    const module = source && checker.getSymbolAtLocation(source);
    if (!module) throw new Error(`无法读取公开入口：${id}`);
    const members = [];
    for (const symbol of checker.getExportsOfModule(module).toSorted(byName)) {
      const target = resolveAlias(symbol);
      const name = reference(symbol);
      if (!origins.has(name)) {
        origins.set(name, { entry: id, name: symbol.name });
      }
      if (!seen.has(target) && names.has(target)) members.push(target);
      if (name !== symbol.name || seen.has(target) || !names.has(target)) {
        members.push(`export { ${name === symbol.name ? name : name + " as " + symbol.name} };`);
      }
      seen.add(target);
    }
    sections.push({ id, members });
  }

  // 遍历 Map 时，新发现的依赖加入队尾。只记录可达符号，不抓取同模块的其余声明。
  const bodies = new Map();
  for (const [symbol, name] of names) {
    references = new Set();
    dependencies.set(name, references);
    bodies.set(
      symbol,
      symbol.declarations
        .map((node) =>
          ts.isSourceFile(node)
            ? `namespace ${name} { ${moduleMembers(symbol).join(", ")} }`
            : print(node),
        )
        .join("\n"),
    );
  }
  const referenced = [...names.keys()]
    .filter((symbol) => !seen.has(symbol))
    .toSorted((a, b) => compare(names.get(a), names.get(b)));
  if (referenced.length) sections.push({ id: "Referenced declarations", members: referenced });
  // Map 迭代会继续访问新加入的可达符号，将间接引用归到一个真实的公开导出。
  for (const [name, origin] of origins) {
    for (const target of dependencies.get(name) ?? []) {
      if (!origins.has(target)) origins.set(target, origin);
    }
  }
  const contracts =
    sections
      .map(
        ({ id, members }) =>
          `// ${id}\n\n` + members.map((member) => bodies.get(member) ?? member).join("\n\n"),
      )
      .join("\n\n") + "\n";
  return { contracts, contractOrigins: origins };
}

function normalizeSnapshot(context) {
  const visit = (node) => ts.visitEachChild(orderProperties(node), visit, context);
  return (tree) => ts.visitNode(tree, visit);
}

function snapshotStatements(text) {
  const source = ts.createSourceFile(CONTRACT_PATH + ".ts", text, ts.ScriptTarget.Latest, true);
  const normalized = ts.transform(source, [normalizeSnapshot]);
  try {
    let entry;
    return source.statements.map((statement, index) => {
      // 快照只写入口标题，不写源码注释。由 AST 识别标题，避免匹配模板字面量里的 //。
      const headings = ts
        .getLeadingCommentRanges(text, statement.pos)
        ?.map(({ pos, end }) => text.slice(pos + 3, end));
      entry = headings?.at(-1) ?? entry;
      const name =
        statement.name?.getText(source) ??
        statement.declarationList?.declarations[0]?.name.getText(source) ??
        statement.exportClause?.elements?.[0]?.name.getText(source);
      return {
        entry,
        headings,
        name,
        lines: printer
          .printNode(ts.EmitHint.Unspecified, normalized.transformed[0].statements[index], source)
          .split("\n"),
        start: source.getLineAndCharacterOfPosition(statement.getStart(source)).line,
        end: source.getLineAndCharacterOfPosition(statement.end).line,
      };
    });
  } finally {
    normalized.dispose();
  }
}

/** 比较时对历史快照应用生成规则，并保留原快照行号以便定位。 */
export function contractDifference(expected, actual, origins) {
  if (expected === actual) return undefined;
  const baseline = snapshotStatements(expected);
  const current = snapshotStatements(actual);
  const raw = expected.split("\n");
  for (let index = 0; index < Math.max(baseline.length, current.length); index++) {
    const before = baseline[index];
    const after = current[index];
    const oldLines = before?.lines ?? [];
    const newLines = after?.lines ?? [];
    let line = 0;
    while (line < Math.max(oldLines.length, newLines.length) && oldLines[line] === newLines[line]) {
      line++;
    }
    const headingChanged = before?.headings?.join("\n") !== after?.headings?.join("\n");
    if (!headingChanged && line === oldLines.length && line === newLines.length) continue;

    const location = before ? raw.slice(before.start, before.end + 1).indexOf(oldLines[line]) : -1;
    const snapshotLine = before ? before.start + Math.max(0, location) + 1 : raw.length;
    const labels = new Set();
    for (const item of [before, after]) {
      if (!item) continue;
      const origin = origins.get(item.name);
      if (origin && (item.entry === origin.entry || item.entry === "Referenced declarations")) {
        const aliasOrReference = item.name === origin.name ? "" : ` (${item.name})`;
        labels.add(`${origin.entry} · ${origin.name}${aliasOrReference}`);
      } else {
        labels.add(`${item.entry} · ${item.name}`);
      }
    }
    return (
      `${CONTRACT_PATH}:${snapshotLine} ${[...labels].join(" / ")} 正式 API 声明发生变化。\n` +
      `- ${(headingChanged ? before?.entry : oldLines[line]) ?? ""}\n` +
      `+ ${(headingChanged ? after?.entry : newLines[line]) ?? ""}`
    );
  }
}
