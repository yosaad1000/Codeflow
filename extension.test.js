import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { collectWorkspaceFiles } from "./workspaceLoader.js";
import { createWebviewHtml } from "./webviewHtml.js";

const manifest = JSON.parse(await readFile(new URL("./package.json", import.meta.url), "utf8"));

test("declares an activated VS Code command and extension entry point", () => {
  assert.equal(manifest.main, "./extension.js");
  assert.ok(manifest.activationEvents.includes("onCommand:codeflowArchitectureExplorer.open"));
  assert.ok(manifest.contributes.commands.some((item) => item.command === "codeflowArchitectureExplorer.open"));
});

test("collects source files from workspace folders and applies analysis limits", async () => {
  const root = { name: "sample", uri: { fsPath: "C:\\sample" } };
  const filesByPath = new Map([
    ["C:\\sample\\src\\main.ts", Buffer.from("export function main() {}")],
    ["C:\\sample\\node_modules\\pkg\\index.js", Buffer.from("ignored")],
    ["C:\\sample\\src\\large.js", Buffer.from("too large")],
  ]);
  const uris = [...filesByPath.keys()].map((fsPath) => ({ fsPath }));
  const vscode = {
    workspace: {
      async findFiles(_include, _exclude, maxResults) {
        assert.equal(maxResults, 3);
        return uris;
      },
      getWorkspaceFolder(uri) {
        return uri.fsPath.startsWith(root.uri.fsPath) ? root : undefined;
      },
      asRelativePath(uri) {
        return uri.fsPath.slice(root.uri.fsPath.length + 1);
      },
      fs: {
        async stat(uri) {
          return { size: filesByPath.get(uri.fsPath).byteLength };
        },
        async readFile(uri) {
          return filesByPath.get(uri.fsPath);
        },
      },
    },
  };

  const result = await collectWorkspaceFiles(vscode, [root], {
    maxFileBytes: 8,
    maxTotalBytes: 100,
    maxFiles: 2,
  });

  assert.equal(result.name, "sample");
  assert.deepEqual(result.files, []);
  assert.equal(result.omittedCount, 2);
});

test("names files from multi-root workspaces and skips generated folders", async () => {
  const first = { name: "frontend", uri: { fsPath: "C:\\repo\\frontend" } };
  const second = { name: "backend", uri: { fsPath: "C:\\repo\\backend" } };
  const files = [
    { fsPath: "C:\\repo\\frontend\\src\\app.js", root: first, content: "const app = true;" },
    { fsPath: "C:\\repo\\backend\\node_modules\\lib\\index.js", root: second, content: "ignored" },
  ];
  const vscode = {
    workspace: {
      async findFiles() {
        return files.map(({ fsPath }) => ({ fsPath }));
      },
      getWorkspaceFolder(uri) {
        return files.find((item) => item.fsPath === uri.fsPath)?.root;
      },
      asRelativePath(uri) {
        const root = files.find((item) => item.fsPath === uri.fsPath).root;
        return uri.fsPath.slice(root.uri.fsPath.length + 1);
      },
      fs: {
        async stat(uri) {
          return { size: files.find((item) => item.fsPath === uri.fsPath).content.length };
        },
        async readFile(uri) {
          return Buffer.from(files.find((item) => item.fsPath === uri.fsPath).content);
        },
      },
    },
  };

  const result = await collectWorkspaceFiles(vscode, [first, second]);
  assert.equal(result.name, "Workspace");
  assert.deepEqual(result.files, [{ path: "frontend/src/app.js", content: "const app = true;" }]);
});

test("builds webview HTML with extension-local resources and a restrictive CSP", () => {
  const webview = {
    cspSource: "vscode-webview://test",
    asWebviewUri(uri) {
      return `webview:${uri}`;
    },
  };
  const Uri = {
    joinPath(base, file) {
      return `${base}/${file}`;
    },
  };
  const html = createWebviewHtml(
    '<meta http-equiv="Content-Security-Policy" content="__CSP__"><link href="__STYLES_URI__"><script src="__APP_URI__" nonce="__NONCE__"></script>',
    webview,
    "extension",
    Uri,
    "nonce-value",
  );

  assert.match(html, /default-src 'none'/);
  assert.match(html, /script-src 'nonce-nonce-value' vscode-webview:\/\/test/);
  assert.match(html, /style-src vscode-webview:\/\/test/);
  assert.match(html, /base-uri 'none'/);
  assert.match(html, /form-action 'none'/);
  assert.match(html, /webview:extension\/styles\.css/);
  assert.match(html, /webview:extension\/app\.js/);
  assert.doesNotMatch(html, /__CSP__|__APP_URI__|__STYLES_URI__|__NONCE__/);
});
