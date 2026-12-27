import { relative } from "node:path";
import ts from "typescript";
import { collectModuleExports } from "./module-exports.mjs";
import { createContractReferences } from "./public-contract-references.mjs";

export const CONTRACT_PATH = "scripts/packages/public-contracts.snap";

// 先让 TS 生成声明，保留重载、泛型和推断结果，去掉函数体及实现细节。
// 在原路径上用内存声明重新绑定，复用相同的 workspace/paths/TSX 模块解析。
function bindDeclarations(program, entries) {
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
        .map((diagnostic) => formatEmitDiagnostic(program, entries, diagnostic))
        .join("\n") || `未生成公开声明（${entries.map(({ id }) => id).join(", ")}）`,
    );
  }
  const options = program.getCompilerOptions();
  const host = ts.createCompilerHost(options);
  const read = host.readFile;
  host.readFile = (path) => declarations.get(path) ?? read(path);
  return ts.createProgram(program.getRootFileNames(), options, host);
}

function formatEmitDiagnostic(program, entries, diagnostic) {
  const checker = program.getTypeChecker();
  const { file, start } = diagnostic;
  const entryIds = entries
    .filter(({ file: entryFile }) => {
      const visited = new Set();
      function reaches(source) {
        if (!source || visited.has(source)) return false;
        if (source === file) return true;
        visited.add(source);
        return ts.forEachChild(source, function visit(node) {
          const specifier =
            ts.isImportDeclaration(node) || ts.isExportDeclaration(node)
              ? node.moduleSpecifier
              : ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)
                ? node.argument.literal
                : undefined;
          const target = specifier && checker.getSymbolAtLocation(specifier);
          return (
            reaches(target?.declarations?.[0]?.getSourceFile()) || ts.forEachChild(node, visit)
          );
        });
      }
      return reaches(program.getSourceFile(entryFile));
    })
    .map(({ id }) => id);
  const scope = entryIds.length
    ? entryIds.join(", ")
    : `入口集合 ${entries.map(({ id }) => id).join(", ")}`;
  let location = file ? relative(program.getCurrentDirectory(), file.fileName) : "";
  if (file && start !== undefined) {
    const { line, character } = file.getLineAndCharacterOfPosition(start);
    location += `:${line + 1}:${character + 1}`;
  }
  const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n");
  return `${scope}${location ? ` · ${location}` : ""} TS${diagnostic.code}: ${message}`;
}

// 不依赖系统 locale。重载的声明顺序影响匹配结果，不能一并排序。
const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const byName = (a, b) => compare(a.name, b.name);
const printer = ts.createPrinter({ removeComments: true, newLine: ts.NewLineKind.LineFeed });
const moduleSymbolFlags = ts.SymbolFlags.Type | ts.SymbolFlags.Value | ts.SymbolFlags.Namespace;
const exportName = (name) =>
  ts.isIdentifierText(name, ts.ScriptTarget.Latest) ? name : JSON.stringify(name);

function orderMembers(node) {
  if (
    !ts.isInterfaceDeclaration(node) &&
    !ts.isTypeLiteralNode(node) &&
    !ts.isClassDeclaration(node)
  )
    return node;

  // 不跨越可能重合的计算键。同名方法作为一组，重载的匹配顺序由组内原序决定。
  const names = new Map();
  const keys = new Map();
  for (const member of node.members) {
    const { name } = member;
    if (!name || isPrivate(member)) continue;
    if (ts.isComputedPropertyName(name)) return node;
    const modifiers = ts.canHaveModifiers(member) ? ts.getModifiers(member) : undefined;
    const isStatic = modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.StaticKeyword);
    const key = `${isStatic ? "static" : "instance"}:${ts.isNumericLiteral(name) ? String(Number(name.text)) : name.text}`;
    const members = names.get(key) ?? [];
    members.push(member);
    names.set(key, members);
    if (modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ProtectedKeyword)) continue;
    const method = ts.isMethodSignature(member) || ts.isMethodDeclaration(member);
    if (method || ts.isPropertySignature(member) || ts.isPropertyDeclaration(member))
      keys.set(member, { key, method });
  }

  const movable = (member) => {
    const candidate = keys.get(member);
    if (!candidate) return false;
    const group = names.get(candidate.key);
    return (
      group.length === 1 || (candidate.method && group.every((item) => keys.get(item)?.method))
    );
  };
  const members = [
    ...node.members.filter(movable).toSorted((a, b) => compare(keys.get(a).key, keys.get(b).key)),
    ...node.members.filter((member) => !movable(member)),
  ];
  if (members.every((member, i) => member === node.members[i])) return node;
  const common = [node.modifiers, node.name, node.typeParameters, node.heritageClauses, members];
  if (ts.isInterfaceDeclaration(node))
    return ts.factory.updateInterfaceDeclaration(node, ...common);
  if (ts.isClassDeclaration(node)) return ts.factory.updateClassDeclaration(node, ...common);
  return ts.factory.updateTypeLiteralNode(node, members);
}

function isPrivate(node) {
  return (
    ts.isClassElement(node) &&
    !ts.isConstructorDeclaration(node) &&
    ((node.name && ts.isPrivateIdentifier(node.name)) ||
      ts.getModifiers(node)?.some((m) => m.kind === ts.SyntaxKind.PrivateKeyword))
  );
}

function importType(ref, typeArguments, isTypeOf) {
  const module = ts.factory.createLiteralTypeNode(ts.factory.createStringLiteral(ref.module));
  const qualifier = ref.path
    .map((name) => ts.factory.createIdentifier(name))
    .reduce(
      (left, right) => (left ? ts.factory.createQualifiedName(left, right) : right),
      undefined,
    );
  return ts.factory.createImportTypeNode(module, undefined, qualifier, typeArguments, isTypeOf);
}

/** 只追踪正式导出及其传递引用。按符号身份去重，递归类型和同名但不同源的类型均可表示。 */
export function describeContracts(program, entries, collectExports = collectModuleExports) {
  const declarations = bindDeclarations(program, entries);
  const checker = declarations.getTypeChecker();
  const names = new Map();
  const used = new Set();
  const sections = [];
  const origins = new Map();
  const dependencies = new Map();
  let references;
  const {
    resolveAlias,
    externalFile,
    entityReference,
    symbolReference,
    moduleReference,
    exportedReference,
  } = createContractReferences(declarations, checker);
  const externalImports = new Map();
  const wrapped = new Map();
  const typeOnlyBodies = new Set();
  const exportCache = new Map();

  function exportKinds(module) {
    return new Map(
      collectExports(checker, module, exportCache).map(({ name, kind }) => [name, kind]),
    );
  }

  function isTypeOnly(symbol, kinds) {
    return (
      Boolean(checker.getTypeOnlyAliasDeclaration(symbol)) ||
      (kinds.get(symbol.name) === "type" &&
        Boolean(resolveAlias(symbol).flags & ts.SymbolFlags.Value))
    );
  }

  function allocate(base) {
    let name = base;
    for (
      let i = 2;
      used.has(name) || checker.resolveName(name, undefined, moduleSymbolFlags, false);
      i++
    ) {
      name = `${base}_${i}`;
    }
    used.add(name);
    return name;
  }

  function externalBinding(ref, origin) {
    if (!externalImports.has(ref.module)) {
      const name = allocate("__ContractImport");
      externalImports.set(ref.module, name);
    }
    const name = recordReference(externalImports.get(ref.module));
    if (origin && !origins.has(name)) origins.set(name, origin);
    return [name, ...ref.path].join(".");
  }

  function recordReference(name) {
    references?.add(name);
    return name;
  }

  function reference(symbol) {
    const target = resolveAlias(symbol);
    if (names.has(target)) return recordReference(names.get(target));
    const source = target.declarations?.[0]?.getSourceFile();
    if (!source) throw new Error(`无法解析公开声明：${symbol.name}`);
    // 全局声明不展开；本地符号分配时会避开全局绑定。
    if (declarations.isSourceFileDefaultLibrary(source)) return recordReference(target.name);
    if (externalFile(source)) {
      const ref = symbolReference(symbol);
      if (ref) return externalBinding(ref);
      const global = checker.resolveName(target.name, undefined, moduleSymbolFlags, false);
      if (global === target) return recordReference(target.name);
      throw new Error(`无法确定公开引用的外部模块：${symbol.name}`);
    }
    const base = ts.isSourceFile(target.declarations[0]) ? "Module" : target.name;
    const name = allocate(base === "default" ? "__ContractDefault" : base);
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

      if (ts.isTypeReferenceNode(node) || ts.isTypeQueryNode(node)) {
        const ref = entityReference(ts.isTypeReferenceNode(node) ? node.typeName : node.exprName);
        if (ref)
          return importType(
            ref,
            ts.visitNodes(node.typeArguments, visit),
            ts.isTypeQueryNode(node),
          );
      }
      if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
        const path =
          node.qualifier
            ?.getText()
            .split(".")
            .map((part) => part.trim()) ?? [];
        const ref = moduleReference(node.argument.literal, path);
        if (ref) return importType(ref, ts.visitNodes(node.typeArguments, visit), node.isTypeOf);
      }
      if (ts.isQualifiedName(node) || ts.isPropertyAccessExpression(node)) {
        const ref = entityReference(node);
        if (ref) return ts.factory.createIdentifier(externalBinding(ref));
      }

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
          const name = ts.factory.createIdentifier(reference(symbol));
          if (!ts.isImportTypeNode(node)) return name;
          const args = ts.visitNodes(node.typeArguments, visit);
          return node.isTypeOf
            ? ts.factory.createTypeQueryNode(name, args)
            : ts.factory.createTypeReferenceNode(name, args);
        }
      }
      // 先排序再发现引用，使同名类型的消歧也不受属性书写顺序影响。
      return ts.visitEachChild(orderMembers(node), visit, context);
    }
    return (tree) => ts.visitNode(tree, visit);
  }

  function print(node, name, hideValue) {
    const modifiers = ts.canHaveModifiers(node) ? (ts.getModifiers(node) ?? []) : [];
    const isDefault = modifiers.some((modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword);
    const result = ts.transform(node, [transform]);
    try {
      let declaration = result.transformed[0];
      if (isDefault) {
        // 匿名默认声明也需要一个稳定的本地绑定，公开名由单独的 export 保留。
        const kept = ts
          .getModifiers(declaration)
          .filter(
            (modifier) =>
              ![
                ts.SyntaxKind.ExportKeyword,
                ts.SyntaxKind.DefaultKeyword,
                ts.SyntaxKind.DeclareKeyword,
              ].includes(modifier.kind),
          );
        if (ts.isClassDeclaration(declaration)) {
          declaration = ts.factory.updateClassDeclaration(
            declaration,
            [ts.factory.createModifier(ts.SyntaxKind.DeclareKeyword), ...kept],
            declaration.name ?? ts.factory.createIdentifier(name),
            declaration.typeParameters,
            declaration.heritageClauses,
            declaration.members,
          );
        } else if (ts.isFunctionDeclaration(declaration)) {
          declaration = ts.factory.updateFunctionDeclaration(
            declaration,
            [ts.factory.createModifier(ts.SyntaxKind.DeclareKeyword), ...kept],
            declaration.asteriskToken,
            declaration.name ?? ts.factory.createIdentifier(name),
            declaration.typeParameters,
            declaration.parameters,
            declaration.type,
            declaration.body,
          );
        } else {
          declaration = ts.factory.replaceModifiers(declaration, kept);
        }
      }
      const output = printer.printNode(ts.EmitHint.Unspecified, declaration, node.getSourceFile());
      if (!ts.isVariableDeclaration(node))
        return hideValue ? output.replace(/^export /u, "") : output;
      const kind =
        node.parent.flags & ts.NodeFlags.Const
          ? "const"
          : node.parent.flags & ts.NodeFlags.Let
            ? "let"
            : "var";
      return `declare ${kind} ${output};`;
    } finally {
      result.dispose();
    }
  }

  function externalExport(symbol, ref, typeOnlyExport, entry) {
    const typeOnly = typeOnlyExport ? " type" : "";
    const specifier = JSON.stringify(ref.module);
    const exported = exportName(symbol.name);
    if (!ref.path.length) return `export${typeOnly} * as ${exported} from ${specifier};`;
    if (ref.path.length === 1) {
      const imported = exportName(ref.path[0]);
      return `export${typeOnly} { ${imported === exported ? imported : `${imported} as ${exported}`} } from ${specifier};`;
    }
    const binding = allocate("__ContractExport");
    const origin = { entry, name: symbol.name };
    origins.set(binding, origin);
    return `import ${binding} = ${externalBinding(ref, origin)};\nexport${typeOnly} { ${binding} as ${exported} };`;
  }

  function moduleMembers(module) {
    const kinds = exportKinds(module);
    return checker
      .getExportsOfModule(module)
      .toSorted(byName)
      .map((symbol) => {
        const typeOnly = isTypeOnly(symbol, kinds);
        const ref = exportedReference(module, symbol);
        const target = ref ? externalBinding(ref) : wrappedReference(symbol);
        const renamed = symbol.name === "default" || exportName(symbol.name) !== symbol.name;
        if (typeOnly || renamed) {
          const local = renamed ? allocate("__ContractMember") : symbol.name;
          const alias = renamed ? `${local} as ${exportName(symbol.name)}` : local;
          return `import ${local} = ${target};\nexport${typeOnly ? " type" : ""} { ${alias} };`;
        }
        return `export import ${symbol.name} = ${target};`;
      })
      .join("\n");
  }

  function wrappedReference(symbol) {
    const target = resolveAlias(symbol);
    const name = reference(symbol);
    if (!wrapped.has(target)) wrapped.set(target, allocate(`__ContractMembers_${name}`));
    return `${wrapped.get(target)}.${name}`;
  }

  // 入口直接列出各自的声明。已经由其他入口记录过的符号只写重导出关系。
  const seen = new Set();
  for (const { id, file } of entries.toSorted((a, b) => compare(a.id, b.id))) {
    if (/\/(?:internals|testing)$/u.test(id)) continue;
    const source = declarations.getSourceFile(file);
    const module = source && checker.getSymbolAtLocation(source);
    if (!module) throw new Error(`无法读取公开入口：${id}`);
    const members = [];
    const kinds = exportKinds(module);
    for (const symbol of checker.getExportsOfModule(module).toSorted(byName)) {
      const ref = exportedReference(module, symbol);
      const typeOnly = isTypeOnly(symbol, kinds);
      if (ref) {
        members.push(externalExport(symbol, ref, typeOnly, id));
        continue;
      }
      const target = resolveAlias(symbol);
      const name = reference(symbol);
      if (!origins.has(name)) {
        origins.set(name, { entry: id, name: symbol.name });
      }
      const hideValue = typeOnly && Boolean(target.flags & ts.SymbolFlags.Value);
      if (!seen.has(target) && names.has(target)) {
        if (hideValue) typeOnlyBodies.add(target);
        members.push(target);
      }
      if (name !== symbol.name || hideValue || seen.has(target) || !names.has(target)) {
        const keyword = typeOnly ? " type" : "";
        members.push(
          `export${keyword} { ${name === symbol.name ? name : name + " as " + exportName(symbol.name)} };`,
        );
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
            ? printNamespace(name, moduleMembers(symbol))
            : print(node, name, typeOnlyBodies.has(symbol)),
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
  for (const [symbol, container] of wrapped) {
    const name = names.get(symbol);
    const body = parseSnapshot(bodies.get(symbol));
    // 限定的 import 别名保留同一个声明身份，涵盖泛型、类型与值及嵌套命名空间。
    const exports = body.statements.map((statement) =>
      statement.getText(body).replace(/^(?:export )?(?:declare )?/u, "export "),
    );
    bodies.set(
      symbol,
      `${printNamespace(container, exports.join("\n"))}\nimport ${name} = ${container}.${name};`,
    );
    if (origins.has(name)) origins.set(container, origins.get(name));
  }
  const importBlock = [...externalImports]
    .map(([module, name]) => `import * as ${name} from ${JSON.stringify(module)};`)
    .join("\n");
  const contracts =
    [
      ...(importBlock ? [`// External references\n\n${importBlock}`] : []),
      ...sections.map(
        ({ id, members }) =>
          `// ${id}\n\n` + members.map((member) => bodies.get(member) ?? member).join("\n\n"),
      ),
    ].join("\n\n") + "\n";
  parseSnapshot(contracts);
  return { contracts, contractOrigins: origins };
}

function printNamespace(name, members) {
  const source = parseSnapshot(`declare namespace ${name} {\n${members}\n}`);
  return printer.printNode(ts.EmitHint.Unspecified, source.statements[0], source);
}

function normalizeSnapshot(context) {
  const visit = (node) => ts.visitEachChild(orderMembers(node), visit, context);
  return (tree) => ts.visitNode(tree, visit);
}

function parseSnapshot(text) {
  const source = ts.createSourceFile(CONTRACT_PATH + ".ts", text, ts.ScriptTarget.Latest, true);
  if (source.parseDiagnostics.length) {
    throw new Error(
      source.parseDiagnostics
        .map((diagnostic) => {
          const { line, character } = source.getLineAndCharacterOfPosition(diagnostic.start);
          const heading = text
            .slice(0, diagnostic.start)
            .split("\n")
            .findLast((row) => row.startsWith("// "));
          return `${CONTRACT_PATH}:${line + 1}:${character + 1} ${heading?.slice(3) ?? "声明快照"} TS${diagnostic.code}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n")}`;
        })
        .join("\n"),
    );
  }
  return source;
}

function snapshotStatements(text) {
  const source = parseSnapshot(text);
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
        statement.exportClause?.elements?.[0]?.name.getText(source) ??
        statement.exportClause?.name?.getText(source) ??
        statement.importClause?.namedBindings?.name?.getText(source);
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
  if (expected === actual) {
    parseSnapshot(actual);
    return undefined;
  }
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
      if (
        origin &&
        (item.entry === origin.entry ||
          ["Referenced declarations", "External references"].includes(item.entry))
      ) {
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
