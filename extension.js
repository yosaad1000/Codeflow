import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import * as vscode from "vscode";

import { analyzeFiles } from "./analyzer.js";
import { ArchitectureTreeProvider } from "./architectureTreeProvider.js";
import { sourceSelection } from "./sourceNavigation.js";
import { collectWorkspaceFiles } from "./workspaceLoader.js";
import { createWebviewHtml } from "./webviewHtml.js";

const TREE_VIEW_ID = "codeflowArchitectureExplorer.tree";
let treeProvider;
let treeView;
let visualizationPanel;
let visualizationReady = false;
let pendingFocus;
let workspaceState;
let refreshSequence = 0;
let extensionContext;

export function activate(context) {
  extensionContext = context;
  treeProvider = new ArchitectureTreeProvider(vscode);
  treeView = vscode.window.createTreeView(TREE_VIEW_ID, {
    treeDataProvider: treeProvider,
    showCollapseAll: true,
  });
  context.subscriptions.push(treeView, treeProvider);

  register(context, "codeflowArchitectureExplorer.open", () => generateArchitecture());
  register(context, "codeflowArchitectureExplorer.generate", () => generateArchitecture());
  register(context, "codeflowArchitectureExplorer.refresh", () => refreshWorkspace());
  register(context, "codeflowArchitectureExplorer.openItem", (node) => openVisualization(node));
  register(context, "codeflowArchitectureExplorer.goToSource", (node) => navigateToSource(node?.source));
  register(context, "codeflowArchitectureExplorer.analyzeCurrentFile", (uri) => analyzeCurrentFile(uri));
  register(context, "codeflowArchitectureExplorer.analyzeCurrentFunction", () => analyzeCurrentFunction());
  register(context, "codeflowArchitectureExplorer.showArchitecturalContext", (uri) => showArchitecturalContext(uri));
  register(context, "codeflowArchitectureExplorer.search", () => searchArchitecture());
  register(context, "codeflowArchitectureExplorer.showDependencies", (node) => showRelated(node, "imports"));
  register(context, "codeflowArchitectureExplorer.showCallers", (node) => showRelated(node, "callers"));
  register(context, "codeflowArchitectureExplorer.showCallees", (node) => showRelated(node, "callees"));
}

export function deactivate() {
  visualizationPanel = undefined;
  visualizationReady = false;
  workspaceState = undefined;
}

function register(context, command, handler) {
  context.subscriptions.push(vscode.commands.registerCommand(command, async (...args) => {
    try {
      return await handler(...args);
    } catch (error) {
      reportError(error);
      return undefined;
    }
  }));
}

async function generateArchitecture() {
  await refreshWorkspace();
  if (!workspaceState) return;
  await vscode.commands.executeCommand("workbench.view.explorer");
  await vscode.commands.executeCommand(`${TREE_VIEW_ID}.focus`);
  await openVisualization({ kind: "repository" });
}

async function refreshWorkspace(focus = pendingFocus) {
  const sequence = ++refreshSequence;
  const folders = vscode.workspace.workspaceFolders;
  if (!folders || folders.length === 0) {
    workspaceState = undefined;
    treeProvider.setAnalysis(null, "Workspace");
    if (visualizationPanel && visualizationReady) {
      await visualizationPanel.webview.postMessage({
        type: "workspace",
        files: [],
        name: "Workspace",
        omittedCount: 0,
      });
    }
    vscode.window.showInformationMessage("Open a folder or workspace before generating its architecture.");
    return;
  }

  const collected = await collectWorkspaceFiles(vscode, folders);
  if (sequence !== refreshSequence) return;
  const analysis = analyzeFiles(collected.files, collected.name);
  workspaceState = { ...collected, analysis };
  treeProvider.setAnalysis(analysis, collected.name);
  if (visualizationPanel && visualizationReady) await postWorkspace(focus);
  return workspaceState;
}

async function openVisualization(focus) {
  pendingFocus = focus
    ? { id: focus.id, kind: focus.kind, label: focus.label, source: focus.source }
    : { kind: "repository" };
  if (!workspaceState) await refreshWorkspace(pendingFocus);
  if (!vscode.workspace.workspaceFolders?.length) return;

  if (visualizationPanel) {
    visualizationPanel.reveal(vscode.ViewColumn.One);
    if (visualizationReady) await postWorkspace(pendingFocus);
    return;
  }

  const templateUri = vscode.Uri.joinPath(contextExtensionUri(), "index.html");
  const template = await readFile(templateUri.fsPath, "utf8");
  const panel = vscode.window.createWebviewPanel(
    "codeflowArchitectureExplorer.visualization",
    "Codeflow Architecture",
    vscode.ViewColumn.One,
    {
      enableScripts: true,
      localResourceRoots: [contextExtensionUri()],
      retainContextWhenHidden: true,
    },
  );
  visualizationPanel = panel;
  extensionContext.subscriptions.push(panel);
  panel.onDidDispose(() => {
    if (visualizationPanel === panel) {
      visualizationPanel = undefined;
      visualizationReady = false;
    }
  }, null, extensionContext.subscriptions);

  panel.webview.onDidReceiveMessage((message) => {
    void handleWebviewMessage(message).catch(reportError);
  }, null, extensionContext.subscriptions);

  const nonce = randomBytes(16).toString("base64");
  panel.webview.html = createWebviewHtml(template, panel.webview, contextExtensionUri(), vscode.Uri, nonce);
}

async function handleWebviewMessage(message) {
  if (message?.type === "ready") {
    visualizationReady = true;
    await postWorkspace(pendingFocus);
  } else if (message?.type === "refresh") {
    await refreshWorkspace(pendingFocus);
  } else if (message?.type === "navigate") {
    await navigateToSource(message.source);
  }
}

function contextExtensionUri() {
  if (!extensionContext) throw new Error("The Codeflow extension is not active.");
  return extensionContext.extensionUri;
}

async function postWorkspace(focus) {
  if (!visualizationPanel || !workspaceState) return;
  const { files, name, omittedCount, analysis } = workspaceState;
  const delivered = await visualizationPanel.webview.postMessage({
    type: "workspace",
    files,
    name,
    omittedCount,
    analysis,
    focus,
  });
  if (!delivered) throw new Error("The Architecture visualization is not ready to receive workspace data.");
}

function relativePathFor(uri) {
  const folders = vscode.workspace.workspaceFolders || [];
  const folder = vscode.workspace.getWorkspaceFolder(uri);
  if (!folder) return undefined;
  const relativePath = vscode.workspace.asRelativePath(uri, false).replace(/\\/g, "/");
  return folders.length > 1 ? `${folder.name}/${relativePath}` : relativePath;
}

function currentEditorTarget() {
  const editor = vscode.window.activeTextEditor;
  if (!editor || !workspaceState) return undefined;
  if (editor.document.isDirty) {
    vscode.window.showInformationMessage("Save the edited file and refresh the architecture before analyzing its current contents.");
    return undefined;
  }
  const path = relativePathFor(editor.document.uri);
  if (!path) return undefined;
  const line = editor.selection.active.line + 1;
  const symbol = workspaceState.analysis.symbols.find((item) => (
    item.source.path === path && item.source.startLine <= line && item.source.endLine >= line
  ));
  if (symbol) return { id: symbol.id, kind: "symbol", label: symbol.name, source: symbol.source };
  const file = workspaceState.analysis.files.find((item) => item.path === path);
  return file ? { id: file.id, kind: "file", label: file.path, source: { path, startLine: 1, endLine: file.lineCount } } : undefined;
}

async function withAnalysis(target) {
  if (!workspaceState) await refreshWorkspace();
  if (workspaceState && target) await openVisualization(target);
  else if (!target) vscode.window.showInformationMessage("Place the cursor in a supported source file in the active workspace.");
}

async function analyzeCurrentFile(uri) {
  if (!workspaceState) await refreshWorkspace();
  const activeUri = uri || vscode.window.activeTextEditor?.document.uri;
  const path = activeUri && relativePathFor(activeUri);
  const file = path && workspaceState?.analysis.files.find((item) => item.path === path);
  await withAnalysis(file
    ? { id: file.id, kind: "file", label: file.path, source: { path, startLine: 1, endLine: file.lineCount } }
    : undefined);
}

async function analyzeCurrentFunction() {
  if (!workspaceState) await refreshWorkspace();
  const target = currentEditorTarget();
  await withAnalysis(target?.kind === "symbol" ? target : undefined);
}

async function showArchitecturalContext(uri) {
  if (!workspaceState) await refreshWorkspace();
  if (uri) {
    const path = relativePathFor(uri);
    const file = path && workspaceState?.analysis.files.find((item) => item.path === path);
    await withAnalysis(file
      ? { id: file.id, kind: "file", label: file.path, source: { path, startLine: 1, endLine: file.lineCount } }
      : undefined);
  } else {
    await withAnalysis(currentEditorTarget());
  }
}

async function searchArchitecture() {
  const filter = await vscode.window.showInputBox({
    prompt: "Filter architecture components, files, symbols, and dependencies",
    placeHolder: "Enter a name or source path",
    value: treeProvider.filter,
  });
  if (filter !== undefined) treeProvider.setFilter(filter);
}

async function showRelated(node, relationshipType) {
  if (!workspaceState) await refreshWorkspace();
  if (!workspaceState) return;
  const analysis = workspaceState.analysis;
  let edges = [];
  if (relationshipType === "imports") {
    edges = analysis.relationships.filter((edge) => edge.type === "imports"
      && (edge.sourceId === node?.id || edge.targetId === node?.id));
  } else {
    const symbol = analysis.symbols.find((item) => item.id === node?.id);
    if (symbol) {
      edges = analysis.relationships.filter((edge) => edge.type === "calls"
        && (relationshipType === "callers" ? edge.targetId === symbol.id : edge.sourceId === symbol.id));
    }
  }
  const items = edges.map((edge) => ({
    label: `${edge.label} · ${edge.provenance}`,
    description: `${edge.source.path}:${edge.source.startLine}`,
    edge,
  }));
  if (!items.length) {
    vscode.window.showInformationMessage("No matching relationships were detected by the current static analysis.");
    return;
  }
  const selected = await vscode.window.showQuickPick(items, { placeHolder: "Select a detected relationship" });
  if (!selected) return;
  const destinationId = relationshipType === "callers"
    ? selected.edge.sourceId
    : relationshipType === "imports" && selected.edge.sourceId === node?.id
      ? selected.edge.targetId
      : relationshipType === "imports"
        ? selected.edge.sourceId
        : selected.edge.targetId;
  const destination = analysis.symbols.find((item) => item.id === destinationId)
    || analysis.components.find((item) => item.id === destinationId);
  if (destination) {
    await openVisualization({
      id: destination.id,
      kind: destination.kind || (destination.symbolIds ? "component" : "symbol"),
      label: destination.name,
      source: destination.source,
    });
  }

}

function reportError(error) {
  const reason = error instanceof Error ? error.message : String(error);
  vscode.window.showErrorMessage(`Codeflow Architecture Explorer: ${reason}`);
}

async function navigateToSource(source) {
  if (!source || typeof source.path !== "string" || !Number.isInteger(source.startLine) || !Number.isInteger(source.endLine)) {
    vscode.window.showErrorMessage("This architecture item has no verified source range.");
    return;
  }
  if (!workspaceState) {
    await refreshWorkspace();
    return;
  }
  const uri = workspaceState.sourceUris.get(source.path);
  if (!uri) {
    vscode.window.showErrorMessage(`The source file is no longer in the active workspace: ${source.path}`);
    return;
  }

  const document = await vscode.workspace.openTextDocument(uri);
  if (document.isDirty) {
    vscode.window.showInformationMessage("Save the edited file and refresh the architecture before using its source mapping.");
    return;
  }
  const snapshot = workspaceState.files.find((file) => file.path === source.path)?.content;
  if (snapshot === undefined || document.getText() !== snapshot) {
    await refreshWorkspace();
    vscode.window.showInformationMessage("The source changed since this map was generated. The architecture has been refreshed; select the item again.");
    return;
  }
  const selection = sourceSelection(source, document);
  if (!selection) {
    vscode.window.showErrorMessage(`The source range is no longer valid in ${source.path}. Refresh the architecture and try again.`);
    return;
  }

  const start = new vscode.Position(selection.startLine, selection.startCharacter);
  const end = new vscode.Position(selection.endLine, selection.endCharacter);
  const editor = await vscode.window.showTextDocument(document, {
    viewColumn: vscode.ViewColumn.One,
    preview: false,
  });
  editor.selection = new vscode.Selection(start, end);
  editor.revealRange(new vscode.Range(start, end), vscode.TextEditorRevealType.InCenter);
}
