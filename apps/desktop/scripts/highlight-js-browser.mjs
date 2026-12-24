import { createRequire } from "node:module";
import { isAbsolute } from "node:path";

/**
 * Bundle the full Highlight.js registry using the upstream ESM grammars.
 * The package's default entry wraps every grammar in CommonJS. Reading its
 * registry at build time preserves all languages and their registration order
 * without making the compiler or its highlighter eager at runtime.
 *
 * @returns {import("vite").Plugin}
 */
export function highlightJsBrowserLanguages() {
  const importers = new Map();

  return {
    name: "inkpoint-highlight-js-browser-languages",
    apply: "build",
    enforce: "pre",
    resolveId(source, importer) {
      if (source !== "highlight.js" || !importer || !isAbsolute(importer)) return;
      const require = createRequire(importer);
      const id = `\0inkpoint:highlight-js:${require.resolve("highlight.js")}`;
      if (!importers.has(id)) importers.set(id, importer);
      return id;
    },
    async load(id) {
      const importer = importers.get(id);
      if (!importer) return;

      const { listLanguages } = createRequire(importer)("highlight.js");
      const languages = listLanguages();
      const imports = [
        "highlight.js/lib/core",
        ...languages.map((name) => `highlight.js/lib/languages/${name}`),
      ];
      const resolved = await Promise.all(
        imports.map(async (specifier) => {
          const dependency = await this.resolve(specifier, importer);
          if (!dependency || dependency.external) this.error(`Cannot bundle ${specifier}`);
          return JSON.stringify(dependency.id);
        }),
      );
      return [
        `import highlighter from ${resolved[0]};`,
        ...languages.map((_, index) => `import grammar${index} from ${resolved[index + 1]};`),
        ...languages.map(
          (name, index) =>
            `highlighter.registerLanguage(${JSON.stringify(name)}, grammar${index});`,
        ),
        "export default highlighter;",
        "export { highlighter as HighlightJS };",
      ].join("\n");
    },
  };
}
