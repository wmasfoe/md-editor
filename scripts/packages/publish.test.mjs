import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  detectNpmAuthMode,
  getPendingPublishPackages,
  NPM_AUTH_MODE,
  PUBLISHED_PACKAGE_DIRS,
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

test("release workflow grants id-token write and does not pass static npm tokens", () => {
  const workflow = readFileSync(
    new URL("../../.github/workflows/release-npm-packages.yml", import.meta.url),
    "utf8",
  );
  assert.match(workflow, /^\s+id-token:\s*write\s*$/m);
  assert.match(workflow, /^\s+GITHUB_TOKEN:\s*\$\{\{\s*secrets\.GITHUB_TOKEN\s*\}\}\s*$/m);
  assert.doesNotMatch(workflow, /^\s*(?:NPM_TOKEN|NODE_AUTH_TOKEN):/m);
  assert.doesNotMatch(workflow, /secrets\.NPM_TOKEN/);
});
