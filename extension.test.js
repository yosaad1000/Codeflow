import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { collectWorkspaceFiles } from "./workspaceLoader.js";
import { createWebviewHtml } from "./webviewHtml.js";
import { buildArchitectureTree } from "./architectureTree.js";
import { ArchitectureTreeProvider } from "./architectureTreeProvider.js";
import { sourceSelection } from "./sourceNavigation.js";

const manifest = JSON.parse(await readFile(new URL("./package.json", import.meta.url), "utf8"));

test("declares an activated VS Code command and extension entry point", () => {
  assert.equal(manifest.main, "./extension.js");
  assert.ok(manifest.activationEvents.includes("onView:codeflowArchitectureExplorer.tree"));
  assert.ok(manifest.contributes.views.explorer.some((item) => item.id === "codeflowArchitectureExplorer.tree"));
  assert.ok(manifest.activationEvents.includes("onCommand:codeflowArchitectureExplorer.generate"));
  assert.ok(manifest.contributes.commands.some((item) => item.command === "codeflowArchitectureExplorer.open"));
  assert.ok(manifest.contributes.commands.some((item) => item.command === "codeflowArchitectureExplorer.refresh"));
  assert.ok(manifest.contributes.commands.some((item) => item.command === "codeflowArchitectureExplorer.setAnthropicApiKey"));
  assert.ok(manifest.contributes.commands.some((item) => item.command === "codeflowArchitectureExplorer.removeAnthropicApiKey"));
  assert.ok(manifest.contributes.commands.some((item) => item.command === "codeflowArchitectureExplorer.explainSelectedCode"));
  assert.equal(manifest.contributes.configuration.properties["codeflow.anthropic.model"].default, "claude-sonnet-4-20250514");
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
  assert.equal(result.sourceUris.size, 0);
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
  assert.equal(result.sourceUris.get("frontend/src/app.js").fsPath, "C:\\repo\\frontend\\src\\app.js");
});

test("builds a UI-independent architecture tree with verified source and relationship provenance", () => {
  const analysis = {
    repository: { fileCount: 1 },
    components: [{
      id: "component:src",
      name: "src",
      description: "1 source file grouped by directory.",
      files: ["file:src/main.js"],
    }],
    files: [{
      id: "file:src/main.js",
      path: "src/main.js",
      language: "JavaScript",
      lineCount: 4,
    }],
    symbols: [{
      id: "symbol:src/main.js:main:1",
      fileId: "file:src/main.js",
      name: "main",
      kind: "function",
      signature: "main()",
      source: { path: "src/main.js", startLine: 1, endLine: 4 },
    }],
    relationships: [{
      id: "import:src/main.js:1:./config.js",
      type: "imports",
      sourceId: "component:src",
      targetId: "external:./config.js",
      label: "./config.js",
      confidence: 0.65,
      provenance: "inferred",
      source: { path: "src/main.js", startLine: 1, endLine: 1 },
    }],
  };
  const tree = buildArchitectureTree(analysis, "sample");
  const [system, dependencies] = tree.children;
  const [component] = system.children;
  const [file] = component.children;
  const [symbol] = file.children;

  assert.equal(tree.kind, "repository");
  assert.equal(symbol.source.startLine, 1);
  assert.equal(symbol.source.endLine, 1);
  assert.match(symbol.description, /end range is syntax-derived/);
  assert.equal(symbol.provenance, "verified");
  assert.equal(component.provenance, "inferred");
  assert.equal(dependencies.children[0].provenance, "inferred");
  assert.deepEqual(buildArchitectureTree(analysis, "sample", "main").children[0].children[0].children[0].children.map((node) => node.id), [symbol.id]);
  assert.deepEqual(buildArchitectureTree(analysis, "sample", "missing").children, []);
});

test("maps verified one-based source lines to exact VS Code selection offsets", () => {
  const document = {
    lineCount: 3,
    lineAt(line) {
      return { text: ["first", "a function();", "last"][line] };
    },
  };

  assert.deepEqual(sourceSelection({ startLine: 2, endLine: 2 }, document), {
    startLine: 1,
    startCharacter: 0,
    endLine: 1,
    endCharacter: 13,
  });
  assert.equal(sourceSelection({ startLine: 0, endLine: 2 }, document), null);
  assert.equal(sourceSelection({ startLine: 2, endLine: 4 }, document), null);
});

test("provides an expandable VS Code tree with item-opening commands", () => {
  class EventEmitter {
    constructor() {
      this.event = () => {};
    }

    fire() {}
    dispose() {}
  }
  class TreeItem {
    constructor(label, collapsibleState) {
      this.label = label;
      this.collapsibleState = collapsibleState;
    }
  }
  const vscode = {
    EventEmitter,
    TreeItem,
    TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
  };
  const analysis = {
    repository: { fileCount: 1 },
    components: [{
      id: "component:src",
      name: "src",
      description: "Directory grouped component.",
      files: ["file:src/main.js"],
    }],
    files: [{
      id: "file:src/main.js",
      path: "src/main.js",
      language: "JavaScript",
      lineCount: 1,
    }],
    symbols: [],
    relationships: [],
  };
  const provider = new ArchitectureTreeProvider(vscode);
  assert.deepEqual(provider.getChildren(), []);
  provider.setAnalysis(analysis, "sample");
  const [root] = provider.getChildren();
  const [system] = provider.getChildren(root);
  const [component] = provider.getChildren(system);
  const item = provider.getTreeItem(component);

  assert.equal(item.contextValue, "component");
  assert.equal(item.command.command, "codeflowArchitectureExplorer.openItem");
  assert.equal(item.collapsibleState, vscode.TreeItemCollapsibleState.Collapsed);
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
