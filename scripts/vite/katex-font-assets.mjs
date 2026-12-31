import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";

export function katexFontAssets() {
  let requireFromApp;
  return {
    name: "katex-font-assets",
    config() {
      return {
        css: {
          postcss: {
            plugins: [
              {
                postcssPlugin: "katex-font-formats",
                Once(css) {
                  css.walkAtRules("font-face", (face) => {
                    if (
                      !face.nodes.some(
                        ({ prop, value }) => prop === "font-family" && /^["']?KaTeX_/.test(value),
                      )
                    ) {
                      return;
                    }

                    // Rewrite before Vite resolves URLs. Only remove a local
                    // TrueType source when the same face has both web formats.
                    face.walkDecls("src", (source) => {
                      const fonts = source.value.split(",");
                      const trueType = fonts
                        .at(-1)
                        ?.match(
                          /url\(["']?[^)]*\b(KaTeX_[\w-]+)\.ttf["']?\)\s*format\(["']?truetype["']?\)/,
                        );
                      if (
                        trueType &&
                        ["woff2", "woff"].every((format, index) =>
                          fonts[index]?.includes(`/${trueType[1]}.${format}`),
                        )
                      ) {
                        source.value = fonts.slice(0, -1).join(",");
                      }
                    });
                  });
                },
              },
            ],
          },
        },
        build: {
          // Give the editor and standalone export one URL for every face,
          // including faces smaller than Vite's default inline limit.
          assetsInlineLimit: (path) =>
            /[/\\]katex[/\\]dist[/\\]fonts[/\\]KaTeX_[\w-]+\.woff2?$/.test(path)
              ? false
              : undefined,
        },
      };
    },
    configResolved({ root }) {
      requireFromApp = createRequire(resolve(root, "package.json"));
    },
    generateBundle() {
      // Preserve the CSS package's MIT notice. Each unmodified font also
      // retains its original copyright and SIL OFL metadata.
      this.emitFile({
        type: "asset",
        fileName: "licenses/KaTeX-MIT.txt",
        source: readFileSync(requireFromApp.resolve("katex/LICENSE")),
      });
    },
  };
}
