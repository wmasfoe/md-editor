import { isAbsolute } from "node:path";
import ts from "typescript";

export function createContractReferences(program, checker) {
  const resolveAlias = (symbol) =>
    symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  const exportsOf = (symbol) => checker.getExportsOfModule(resolveAlias(symbol));
  const externalFile = (file) => program.isSourceFileFromExternalLibrary(file);

  function moduleReference(specifier, path, seen = new Set()) {
    const module = specifier && checker.getSymbolAtLocation(specifier);
    if (!module) return undefined;
    // 保留调用方穿越外部模块边界时使用的说明符和导出路径。
    const source = module.declarations?.[0]?.getSourceFile();
    if (
      source &&
      externalFile(source) &&
      !specifier.text.startsWith(".") &&
      !isAbsolute(specifier.text)
    ) {
      return { module: specifier.text, path };
    }
    if (!path.length) return undefined;
    const member = exportsOf(module).find((item) => item.name === path[0]);
    return member && exportedReference(module, member, path.slice(1), seen);
  }

  function exportedReference(module, member, suffix = [], seen = new Set()) {
    const ref = symbolReference(member, suffix, seen);
    if (ref || seen.has(module)) return ref;
    seen.add(module);
    // 普通星号转导出直接复用其目标符号，符号本身没有当前模块的别名声明。
    for (const declaration of module.declarations ?? []) {
      if (!ts.isSourceFile(declaration)) continue;
      for (const statement of declaration.statements) {
        if (
          !ts.isExportDeclaration(statement) ||
          statement.exportClause ||
          !statement.moduleSpecifier ||
          member.name === "default"
        )
          continue;
        const target = checker.getSymbolAtLocation(statement.moduleSpecifier);
        const exported = target && exportsOf(target).find((item) => item.name === member.name);
        if (exported && resolveAlias(exported) === resolveAlias(member)) {
          const origin = moduleReference(statement.moduleSpecifier, [member.name, ...suffix], seen);
          if (origin) return origin;
        }
      }
    }
  }

  function symbolReference(symbol, suffix = [], seen = new Set()) {
    if (!symbol || seen.has(symbol)) return undefined;
    seen.add(symbol);
    const node = symbol.declarations?.[0];
    if (!node) return undefined;
    const parent = ts.findAncestor(
      node,
      (item) => ts.isImportDeclaration(item) || ts.isExportDeclaration(item),
    );
    if (parent?.moduleSpecifier) {
      if (ts.isImportSpecifier(node) || ts.isExportSpecifier(node)) {
        return moduleReference(
          parent.moduleSpecifier,
          [(node.propertyName ?? node.name).text, ...suffix],
          seen,
        );
      }
      if (ts.isNamespaceImport(node) || ts.isNamespaceExport(node)) {
        return moduleReference(parent.moduleSpecifier, suffix, seen);
      }
      if (ts.isImportClause(node))
        return moduleReference(parent.moduleSpecifier, ["default", ...suffix], seen);
    }
    if (ts.isImportEqualsDeclaration(node)) {
      return ts.isExternalModuleReference(node.moduleReference)
        ? moduleReference(node.moduleReference.expression, suffix, seen)
        : entityReference(node.moduleReference, suffix, seen);
    }
    if (symbol.flags & ts.SymbolFlags.Alias) {
      const next = ts.isExportSpecifier(node)
        ? checker.getExportSpecifierLocalTargetSymbol(node)
        : checker.getImmediateAliasedSymbol(symbol);
      return symbolReference(next, suffix, seen);
    }
    if (suffix.length) {
      const member = exportsOf(symbol).find((item) => item.name === suffix[0]);
      return member && exportedReference(symbol, member, suffix.slice(1), seen);
    }
  }

  function entityReference(entity, suffix = [], seen = new Set()) {
    if (ts.isQualifiedName(entity))
      return entityReference(entity.left, [entity.right.text, ...suffix], seen);
    if (ts.isPropertyAccessExpression(entity)) {
      return entityReference(entity.expression, [entity.name.text, ...suffix], seen);
    }
    return symbolReference(checker.getSymbolAtLocation(entity), suffix, seen);
  }

  return {
    resolveAlias,
    externalFile,
    entityReference,
    symbolReference,
    moduleReference,
    exportedReference,
  };
}
