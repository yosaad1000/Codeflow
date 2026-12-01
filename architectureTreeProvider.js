import { buildArchitectureTree } from "./architectureTree.js";

export class ArchitectureTreeProvider {
  constructor(vscode) {
    this.vscode = vscode;
    this.analysis = null;
    this.repositoryName = "Workspace";
    this.filter = "";
    this.changeEmitter = new vscode.EventEmitter();
    this.onDidChangeTreeData = this.changeEmitter.event;
  }

  dispose() {
    this.changeEmitter.dispose();
  }

  setAnalysis(analysis, repositoryName) {
    this.analysis = analysis;
    this.repositoryName = repositoryName;
    this.changeEmitter.fire(undefined);
  }

  setFilter(filter) {
    this.filter = filter;
    this.changeEmitter.fire(undefined);
  }

  getTreeItem(node) {
    const collapsibleState = node.children.length
      ? node.kind === "repository" || node.kind === "section"
        ? this.vscode.TreeItemCollapsibleState.Expanded
        : this.vscode.TreeItemCollapsibleState.Collapsed
      : this.vscode.TreeItemCollapsibleState.None;
    const item = new this.vscode.TreeItem(node.label, collapsibleState);
    item.id = node.id;
    item.contextValue = node.kind;
    item.description = node.provenance;
    item.tooltip = node.description;
    item.accessibilityInformation = { label: `${node.label}. ${node.description}` };
    if (node.source || node.kind === "component") {
      item.command = {
        command: "codeflowArchitectureExplorer.openItem",
        title: "Open Architecture Item",
        arguments: [node],
      };
    }
    return item;
  }

  getChildren(parent) {
    if (!this.analysis) return [];
    const tree = buildArchitectureTree(this.analysis, this.repositoryName, this.filter);
    if (!parent) return [tree];
    if (parent.kind === "repository" || parent.kind === "section" || parent.kind === "component" || parent.kind === "file") {
      return parent.children;
    }
    return [];
  }
}
