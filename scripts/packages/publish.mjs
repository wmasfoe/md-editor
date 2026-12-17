import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

export const PUBLISHED_PACKAGE_DIRS = [
  "core",
  "editor",
  "plugin-sdk",
  "shared",
  "markdown-fidelity",
  "plugin-host",
];

export const NPM_AUTH_MODE = Object.freeze({
  OIDC: "oidc",
  TOKEN: "token",
  NONE: "none",
});

function hasEnvValue(value) {
  return typeof value === "string" && value.trim().length > 0;
}

/**
 * Detect how publishing should authenticate to the npm registry.
 *
 * Trusted Publishing (OIDC) takes precedence over static tokens, matching npm CLI and
 * `pnpm publish` behavior. GitHub Actions exposes `ACTIONS_ID_TOKEN_REQUEST_URL` and
 * `ACTIONS_ID_TOKEN_REQUEST_TOKEN` when the job has the `id-token: write` permission;
 * GitLab CI and CircleCI expose `NPM_ID_TOKEN` after configuring the npm OIDC audience.
 */
export function detectNpmAuthMode(env = process.env) {
  if (
    (hasEnvValue(env.ACTIONS_ID_TOKEN_REQUEST_URL) &&
      hasEnvValue(env.ACTIONS_ID_TOKEN_REQUEST_TOKEN)) ||
    hasEnvValue(env.NPM_ID_TOKEN)
  ) {
    return NPM_AUTH_MODE.OIDC;
  }
  if (hasEnvValue(env.NPM_TOKEN) || hasEnvValue(env.NODE_AUTH_TOKEN)) {
    return NPM_AUTH_MODE.TOKEN;
  }
  return NPM_AUTH_MODE.NONE;
}

/**
 * Check which public packages have a local version not yet published on the npm registry.
 */
export function getPendingPublishPackages(rootDir = root, runNpm = execFileSync) {
  const pending = [];
  for (const dir of PUBLISHED_PACKAGE_DIRS) {
    const pkgJsonPath = join(rootDir, "packages", dir, "package.json");
    const manifest = JSON.parse(readFileSync(pkgJsonPath, "utf8"));
    const localVersion = manifest.version;
    try {
      const stdout = runNpm(
        "npm",
        ["view", manifest.name, "versions", "--json", "--registry", "https://registry.npmjs.org"],
        { encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] },
      );
      const parsed = JSON.parse(stdout);
      const remoteVersions = Array.isArray(parsed) ? parsed : [parsed];
      if (!remoteVersions.includes(localVersion)) {
        pending.push({ name: manifest.name, version: localVersion });
      }
    } catch (error) {
      let code;
      for (const output of [error.stdout, error.stderr]) {
        const text = String(output ?? "");
        try {
          code = JSON.parse(text).error?.code;
        } catch {
          // npm can report errors as plain text on stderr.
          if (/^npm (?:ERR!|error) code E404\s*$/m.test(text)) code = "E404";
        }
        if (code) break;
      }
      if (code !== "E404") {
        throw new Error(`Failed to query npm versions for ${manifest.name}`, { cause: error });
      }
      pending.push({ name: manifest.name, version: localVersion });
    }
  }
  return pending;
}

function run() {
  const authMode = detectNpmAuthMode(process.env);

  // Ensure npm authentication environment variables are mapped for both pnpm and npm.
  if (authMode === NPM_AUTH_MODE.TOKEN && process.env.NPM_TOKEN && !process.env.NODE_AUTH_TOKEN) {
    process.env.NODE_AUTH_TOKEN = process.env.NPM_TOKEN;
  }

  const pending = getPendingPublishPackages(root);
  if (pending.length === 0) {
    console.log("==> No packages have new unpublished versions on npm registry. Skipping release.");
    return;
  }

  console.log(
    `==> Detected ${pending.length} package(s) pending publication: ` +
      pending.map((p) => `${p.name}@${p.version}`).join(", "),
  );

  // Validate npm registry authentication before expensive build and pack steps.
  // Trusted Publishing (OIDC) cannot be validated with `npm whoami`: the CLI has no
  // static token, and whoami does not check OIDC publish permissions.
  if (authMode === NPM_AUTH_MODE.OIDC) {
    console.log(
      "==> Using npm Trusted Publishing (OIDC). Skipping npm whoami authentication check.",
    );
  } else if (authMode === NPM_AUTH_MODE.TOKEN) {
    console.log("==> Verifying npm registry authentication...");
    try {
      const whoami = execFileSync("npm", ["whoami", "--registry", "https://registry.npmjs.org"], {
        cwd: root,
        encoding: "utf8",
        stdio: ["pipe", "pipe", "pipe"],
        env: process.env,
      });
      console.log(`==> Authenticated as: ${whoami.trim()}`);
    } catch (err) {
      console.error(
        "==> Failed to authenticate with npm registry. Ensure NODE_AUTH_TOKEN or NPM_TOKEN is valid.",
        err.message,
      );
      process.exit(1);
    }
  } else {
    console.error(
      "==> No npm authentication configured. Publish from a CI environment with npm " +
        "Trusted Publishing (OIDC) enabled (GitHub Actions job permission `id-token: write`), " +
        "or set NPM_TOKEN / NODE_AUTH_TOKEN for token-based publishing.",
    );
    process.exit(1);
  }

  console.log("==> Running package build and distribution verification...");
  execFileSync("pnpm", ["verify:packages"], { cwd: root, stdio: "inherit", env: process.env });

  console.log("==> Publishing updated packages via Changesets...");
  // Changesets v3 将 `git-tag` 等发布事件以 NDJSON 写入 CHANGESETS_OUTPUT 指向的文件；
  // changesets/action v2 会为自定义 publish script 注入该变量，因此必须原样透传环境
  // （同时保留 npm Trusted Publishing 依赖的 OIDC 环境变量）。
  execFileSync("pnpm", ["exec", "changeset", "publish"], {
    cwd: root,
    stdio: "inherit",
    env: process.env,
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  run();
}
