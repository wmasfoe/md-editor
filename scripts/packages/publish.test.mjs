import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  detectNpmAuthMode,
  getPendingPublishPackages,
  NPM_AUTH_MODE,
  PUBLISHED_PACKAGE_DIRS,
  run,
} from "./publish.mjs";

const root = fileURLToPath(new URL("../..", import.meta.url));

test("treats an npm 404 as an unpublished package", () => {
  const packages = getPendingPublishPackages(root, () => {
    throw Object.assign(new Error("not found"), {
      stdout: JSON.stringify({ error: { code: "E404" } }),
    });
  });
  assert.equal(packages.length, PUBLISHED_PACKAGE_DIRS.length);
});

test("fails on registry errors instead of treating them as unpublished", () => {
  assert.throws(
    () =>
      getPendingPublishPackages(root, () => {
        throw new Error("network failure");
      }),
    /Failed to query npm versions/,
  );
});

test("recognizes npm's 404 error in stderr", () => {
  const packages = getPendingPublishPackages(root, () => {
    throw Object.assign(new Error("not found"), { stderr: "npm error code E404\n" });
  });
  assert.equal(packages.length, PUBLISHED_PACKAGE_DIRS.length);
});

test("does not confuse an unrelated error mentioning E404 with a 404", () => {
  assert.throws(
    () =>
      getPendingPublishPackages(root, () => {
        throw Object.assign(new Error("network failure"), {
          stderr: "npm error request failed for E404\n",
        });
      }),
    /Failed to query npm versions/,
  );
});

test("detects GitHub Actions OIDC environment for trusted publishing", () => {
  assert.equal(
    detectNpmAuthMode({
      ACTIONS_ID_TOKEN_REQUEST_URL: "https://token.actions.githubusercontent.com/oidc",
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: "request-token",
    }),
    NPM_AUTH_MODE.OIDC,
  );
});

test("detects NPM_ID_TOKEN as an OIDC environment", () => {
  assert.equal(detectNpmAuthMode({ NPM_ID_TOKEN: "oidc-id-token" }), NPM_AUTH_MODE.OIDC);
});

test("requires both GitHub Actions OIDC request variables", () => {
  assert.equal(
    detectNpmAuthMode({
      ACTIONS_ID_TOKEN_REQUEST_URL: "https://token.actions.githubusercontent.com/oidc",
    }),
    NPM_AUTH_MODE.NONE,
  );
  assert.equal(
    detectNpmAuthMode({ ACTIONS_ID_TOKEN_REQUEST_TOKEN: "request-token" }),
    NPM_AUTH_MODE.NONE,
  );
});

test("detects token authentication from NPM_TOKEN", () => {
  assert.equal(detectNpmAuthMode({ NPM_TOKEN: "npm-token" }), NPM_AUTH_MODE.TOKEN);
});

test("detects token authentication from NODE_AUTH_TOKEN", () => {
  assert.equal(detectNpmAuthMode({ NODE_AUTH_TOKEN: "node-auth-token" }), NPM_AUTH_MODE.TOKEN);
});

test("prefers OIDC over static tokens when both are configured", () => {
  assert.equal(
    detectNpmAuthMode({
      ACTIONS_ID_TOKEN_REQUEST_URL: "https://token.actions.githubusercontent.com/oidc",
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: "request-token",
      NPM_TOKEN: "npm-token",
      NODE_AUTH_TOKEN: "node-auth-token",
    }),
    NPM_AUTH_MODE.OIDC,
  );
  assert.equal(
    detectNpmAuthMode({ NPM_ID_TOKEN: "oidc-id-token", NPM_TOKEN: "npm-token" }),
    NPM_AUTH_MODE.OIDC,
  );
});

test("reports no authentication when neither OIDC nor token env is configured", () => {
  assert.equal(detectNpmAuthMode({}), NPM_AUTH_MODE.NONE);
});

test("ignores blank authentication environment values", () => {
  assert.equal(
    detectNpmAuthMode({
      ACTIONS_ID_TOKEN_REQUEST_URL: "   ",
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: "",
      NPM_TOKEN: "",
      NODE_AUTH_TOKEN: "",
    }),
    NPM_AUTH_MODE.NONE,
  );
});

function readReleaseWorkflow() {
  return readFileSync(
    new URL("../../.github/workflows/release-npm-packages.yml", import.meta.url),
    "utf8",
  );
}

function getChangesetsActionBlock(workflow) {
  const lines = workflow.split("\n");
  const usesIndex = lines.findIndex((line) => /^\s+uses:\s*changesets\/action@/.test(line));
  assert.notEqual(usesIndex, -1, "workflow 缺少 changesets/action 步骤");
  const usesIndent = lines[usesIndex].match(/^(\s*)/)[1].length;
  const block = [];
  for (let index = usesIndex; index < lines.length; index += 1) {
    const line = lines[index];
    if (index > usesIndex) {
      if (/^\S/.test(line)) break;
      const lineIndent = line.match(/^(\s*)/)[1].length;
      if (/^\s*-\s+name:/.test(line) && lineIndent < usesIndent) break;
    }
    block.push(line);
  }
  return block.join("\n");
}

test("forwards CHANGESETS_OUTPUT and OIDC env to changeset publish", () => {
  const env = {
    ACTIONS_ID_TOKEN_REQUEST_URL: "https://token.actions.githubusercontent.com/oidc",
    ACTIONS_ID_TOKEN_REQUEST_TOKEN: "placeholder-token",
    CHANGESETS_OUTPUT: "/tmp/changesets-output-test.ndjson",
  };
  const calls = [];
  const execFileSyncImpl = (command, args, options) => {
    calls.push({ command, args, options });
    if (command === "npm" && args[0] === "view") {
      throw Object.assign(new Error("not found"), {
        stdout: JSON.stringify({ error: { code: "E404" } }),
      });
    }
    return Buffer.from("");
  };

  run({
    env,
    rootDir: root,
    execFileSyncImpl,
    logger: { log() {}, error() {} },
    exit: () => {
      throw new Error("unexpected exit");
    },
  });

  const publishCall = calls.find(
    ({ command, args }) => command === "pnpm" && args[0] === "exec" && args[1] === "changeset",
  );
  assert.ok(publishCall, "should invoke changeset publish");
  assert.equal(publishCall.options.env, env);
  assert.equal(publishCall.options.env.CHANGESETS_OUTPUT, "/tmp/changesets-output-test.ndjson");
  assert.equal(
    publishCall.options.env.ACTIONS_ID_TOKEN_REQUEST_URL,
    "https://token.actions.githubusercontent.com/oidc",
  );
});

test("creates an empty CHANGESETS_OUTPUT file when there are no pending packages", () => {
  const dir = mkdtempSync(join(tmpdir(), "md-editor-publish-test-"));
  const outputPath = join(dir, "changesets-output.ndjson");
  const versionsByName = new Map(
    PUBLISHED_PACKAGE_DIRS.map((pkgDir) => {
      const manifest = JSON.parse(
        readFileSync(join(root, "packages", pkgDir, "package.json"), "utf8"),
      );
      return [manifest.name, manifest.version];
    }),
  );
  const calls = [];
  try {
    run({
      env: { CHANGESETS_OUTPUT: outputPath },
      rootDir: root,
      execFileSyncImpl: (command, args, options) => {
        calls.push({ command, args, options });
        assert.equal(command, "npm");
        assert.equal(args[0], "view");
        return JSON.stringify([versionsByName.get(args[1])]);
      },
      logger: { log() {}, error() {} },
      exit: () => {
        throw new Error("unexpected exit");
      },
    });

    assert.equal(calls.length, PUBLISHED_PACKAGE_DIRS.length);
    assert.equal(existsSync(outputPath), true);
    assert.equal(readFileSync(outputPath, "utf8"), "");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("release workflow grants id-token write and does not pass static npm tokens", () => {
  const workflow = readReleaseWorkflow();
  assert.match(workflow, /^\s+contents:\s*write\s*$/m);
  assert.match(workflow, /^\s+pull-requests:\s*write\s*$/m);
  assert.match(workflow, /^\s+id-token:\s*write\s*$/m);
  assert.doesNotMatch(workflow, /^\s*(?:NPM_TOKEN|NODE_AUTH_TOKEN):/m);
  assert.doesNotMatch(workflow, /secrets\.NPM_TOKEN/);
});

test("release workflow pins changesets/action v2.2.0 with v2 input names", () => {
  const workflow = readReleaseWorkflow();
  const actionBlock = getChangesetsActionBlock(workflow);
  assert.match(workflow, /^\s+uses:\s*changesets\/action@v2\.2\.0\s*$/m);
  assert.doesNotMatch(workflow, /uses:\s*changesets\/action@(?!v2\.2\.0\b)/);

  assert.match(actionBlock, /^\s+version-script:\s*pnpm changeset:version\s*$/m);
  assert.match(actionBlock, /^\s+publish-script:\s*pnpm release:packages\s*$/m);
  assert.match(actionBlock, /^\s+pr-title:\s*"chore\(release\): version npm packages"\s*$/m);
  assert.match(actionBlock, /^\s+commit-message:\s*"chore\(release\): version npm packages"\s*$/m);
  assert.match(actionBlock, /^\s+push-git-tags:\s*true\s*$/m);
  assert.match(actionBlock, /^\s+push-with-git-cli:\s*true\s*$/m);
  assert.match(actionBlock, /^\s+github-token:\s*\$\{\{\s*secrets\.GITHUB_TOKEN\s*\}\}\s*$/m);

  // v2 遇到旧输入名会直接失败，且不再从 GITHUB_TOKEN env 读取 token（与输入不一致会报错）。
  for (const legacyInput of [
    "publish",
    "version",
    "title",
    "commit",
    "branch",
    "prDraft",
    "createGithubReleases",
    "commitMode",
    "commit-mode",
    "setupGitUser",
  ]) {
    assert.doesNotMatch(
      actionBlock,
      new RegExp(`^\\s+${legacyInput}:`, "m"),
      `workflow 仍在使用 changesets/action v1 输入名: ${legacyInput}`,
    );
  }
  assert.doesNotMatch(actionBlock, /^\s+GITHUB_TOKEN:/m);
});

test("release workflow disables GitHub release creation while keeping git tag pushes", () => {
  const workflow = readReleaseWorkflow();
  const actionBlock = getChangesetsActionBlock(workflow);

  // changesets/action@v2.2.0 的 create-github-releases 默认为 true，且用
  // core.getBooleanInput 解析，必须显式传入带引号的字符串 "false" 才会关闭 Release 创建。
  assert.match(actionBlock, /^\s+create-github-releases:\s*"false"\s*$/m);
  assert.doesNotMatch(actionBlock, /^\s+create-github-releases:\s*(?:true|false)\s*$/m);
  // 关闭 Release 创建不影响 tag 推送：仍通过 Git CLI 推送 annotated tag。
  assert.match(actionBlock, /^\s+push-git-tags:\s*true\s*$/m);
  assert.match(actionBlock, /^\s+push-with-git-cli:\s*true\s*$/m);
});
