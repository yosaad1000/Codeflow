import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import * as vscode from "vscode";

import { collectWorkspaceFiles } from "./workspaceLoader.js";
import { createWebviewHtml } from "./webviewHtml.js";

let explorerPanel;
let explorerReady = false;

export function activate(context) {
  context.subscriptions.push(vscode.commands.registerCommand(
    "codeflowArchitectureExplorer.open",
    async () => {
      try {
        await openExplorer(context);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        vscode.window.showErrorMessage(`Codeflow could not open the Architecture Explorer: ${reason}`);
      }
    },
  ));
}

export function deactivate() {
  explorerPanel = undefined;
  explorerReady = false;
}

async function openExplorer(context) {
  const folders = vscode.workspace.workspaceFolders;
  if (!folders || folders.length === 0) {
    vscode.window.showInformationMessage("Open a folder or workspace before starting the Codeflow Architecture Explorer.");
    return;
  }

  if (explorerPanel) {
    explorerPanel.reveal(vscode.ViewColumn.One);
    if (explorerReady) await sendWorkspace(explorerPanel);
    return;
  }

  const templateUri = vscode.Uri.joinPath(context.extensionUri, "index.html");
  const template = await readFile(templateUri.fsPath, "utf8");
  const panel = vscode.window.createWebviewPanel(
    "codeflowArchitectureExplorer",
    "Codeflow Architecture Explorer",
    vscode.ViewColumn.One,
    {
      enableScripts: true,
      localResourceRoots: [context.extensionUri],
      retainContextWhenHidden: true,
    },
  );
  explorerPanel = panel;
  context.subscriptions.push(panel);
  panel.onDidDispose(() => {
    if (explorerPanel === panel) {
      explorerPanel = undefined;
      explorerReady = false;
    }
  }, null, context.subscriptions);

  const nonce = randomBytes(16).toString("base64");
  panel.webview.onDidReceiveMessage(async (message) => {
    if (!message || (message.type !== "ready" && message.type !== "refresh")) return;
    explorerReady = true;
    await sendWorkspace(panel);
  }, null, context.subscriptions);
  panel.webview.html = createWebviewHtml(template, panel.webview, context.extensionUri, vscode.Uri, nonce);
}

async function sendWorkspace(panel) {
  try {
    const folders = vscode.workspace.workspaceFolders;
    if (!folders || folders.length === 0) {
      vscode.window.showInformationMessage("Open a folder or workspace before refreshing the Codeflow Architecture Explorer.");
      return;
    }
    const workspace = await collectWorkspaceFiles(vscode, folders);
    const delivered = await panel.webview.postMessage({ type: "workspace", ...workspace });
    if (!delivered) throw new Error("The Architecture Explorer webview is not ready to receive workspace data.");
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    vscode.window.showErrorMessage(`Codeflow could not read the active workspace: ${reason}`);
  }
}
