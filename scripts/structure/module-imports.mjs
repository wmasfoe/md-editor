import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import ts from "typescript";

function allTypeOnly(bindings) {
  return bindings?.elements?.length > 0 && bindings.elements.every((element) => element.isTypeOnly);
}

/** 静态可知的模块边。只读 AST，避免把文档示例与普通字符串当作真实依赖。 */
export function readModuleImports(file) {
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest);
  const imports = [];
  function record(node, typeOnly = false) {
    if (node && ts.isStringLiteralLike(node)) imports.push({ specifier: node.text, typeOnly });
  }
  function visit(node) {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      record(
        node.moduleSpecifier,
        clause?.isTypeOnly || (!clause?.name && allTypeOnly(clause?.namedBindings)),
      );
    } else if (ts.isExportDeclaration(node)) {
      record(node.moduleSpecifier, node.isTypeOnly || allTypeOnly(node.exportClause));
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference)
    ) {
      record(node.moduleReference.expression, node.isTypeOnly);
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      record(node.argument.literal, true);
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === "require"))
    ) {
      record(node.arguments[0]);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return imports;
}

/** 每次检查独立缓存，同一源文件在路径、依赖声明、分层规则中只解析一次。 */
export function createImportReader() {
  const cache = new Map();
  return (file) => {
    if (!cache.has(file)) cache.set(file, readModuleImports(file));
    return cache.get(file);
  };
}

// 使用包自己的 tsconfig（含 extends 和 paths）。夹具可只提供根配置，或只有源码。
export function createBoundaryResolver(root, dir) {
  const config = [
    join(dir, "tsconfig.json"),
    join(root, "tsconfig.json"),
    join(root, "tsconfig.base.json"),
  ].find(existsSync);
  const options = config
    ? ts.getParsedCommandLineOfConfigFile(
        config,
        {},
        {
          ...ts.sys,
          onUnRecoverableConfigFileDiagnostic(error) {
            throw new Error(ts.flattenDiagnosticMessageText(error.messageText, "\n"));
          },
        },
      ).options
    : { moduleResolution: ts.ModuleResolutionKind.Bundler };
  const cache = ts.createModuleResolutionCache(root, (path) => path, options);
  return (file, specifier) => {
    // 未安装/未声明的包也必须按原始包名检查，不能因为解析失败而放行。
    const targets = new Set([specifier]);
    const resolved = ts.resolveModuleName(
      specifier,
      resolve(file),
      options,
      ts.sys,
      cache,
    ).resolvedModule;
    if (resolved?.packageId) targets.add(resolved.packageId.name);
    const path =
      resolved?.resolvedFileName ??
      (specifier.startsWith(".") ? resolve(dirname(file), specifier) : undefined);
    if (path) {
      const local = relative(root, path).split(sep).join("/");
      const match = /^packages\/([^/]+)\/(?:src\/)?(.*)$/u.exec(local);
      if (match) targets.add(`@md-editor/${match[1]}/${match[2].replace(/\.[cm]?[jt]sx?$/u, "")}`);
      if (/^(apps|infra)\//u.test(local)) targets.add(`@md-editor/${local}`);
    }
    return targets;
  };
}
