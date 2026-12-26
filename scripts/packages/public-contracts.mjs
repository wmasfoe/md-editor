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
  const printer = ts.createPrinter({ removeComments: true, newLine: ts.NewLineKind.LineFeed });
  const names = new Map();
  const used = new Set();
  const sections = [];
  const resolveAlias = (symbol) =>
    symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;

  function reference(symbol) {
    const target = resolveAlias(symbol);
    if (names.has(target)) return names.get(target);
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
      if (!from?.moduleSpecifier) return symbol.name;
      const imported = `import(${JSON.stringify(from.moduleSpecifier.text)})`;
      // namespace import 的 target.name 是本机绝对文件名，模块说明符本身就是完整引用。
      return ts.isSourceFile(target.declarations[0]) ? imported : `${imported}.${target.name}`;
    }
    const base = ts.isSourceFile(target.declarations[0]) ? "Module" : target.name;
    let name = base;
    for (let i = 2; used.has(name); i++) name = `${base}_${i}`;
    used.add(name);
    names.set(target, name);
    return name;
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
      return ts.visitEachChild(node, visit, context);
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
  for (const [symbol] of names) {
    bodies.set(
      symbol,
      symbol.declarations
        .map((node) =>
          ts.isSourceFile(node)
            ? `namespace ${names.get(symbol)} { ${moduleMembers(symbol).join(", ")} }`
            : print(node),
        )
        .join("\n"),
    );
  }
  const referenced = [...names.keys()]
    .filter((symbol) => !seen.has(symbol))
    .toSorted((a, b) => compare(names.get(a), names.get(b)));
  if (referenced.length) sections.push({ id: "Referenced declarations", members: referenced });
  return (
    sections
      .map(
        ({ id, members }) =>
          `// ${id}\n\n` + members.map((member) => bodies.get(member) ?? member).join("\n\n"),
      )
      .join("\n\n") + "\n"
  );
}
