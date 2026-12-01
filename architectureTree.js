function sourceLabel(source) {
  return source ? `${source.path}:${source.startLine}-${source.endLine}` : "No source location";
}

function filterNode(node, query) {
  const children = node.children.map((child) => filterNode(child, query)).filter(Boolean);
  const text = `${node.label} ${node.description || ""} ${sourceLabel(node.source)}`.toLowerCase();
  return text.includes(query) || children.length ? { ...node, children } : null;
}

export function buildArchitectureTree(analysis, repositoryName, query = "") {
  if (!analysis) {
    return {
      id: "repository",
      kind: "repository",
      label: repositoryName || "Workspace",
      description: "Run Generate Architecture to analyze this workspace.",
      children: [],
    };
  }

  const filesById = new Map(analysis.files.map((file) => [file.id, file]));
  const symbolsByFile = new Map();
  for (const symbol of analysis.symbols) {
    const symbols = symbolsByFile.get(symbol.fileId) || [];
    symbols.push(symbol);
    symbolsByFile.set(symbol.fileId, symbols);
  }

  const componentNodes = analysis.components.map((component) => ({
    id: component.id,
    kind: "component",
    label: component.name,
    description: `${component.description} Directory grouping is a structural heuristic.`,
    provenance: "inferred",
    children: component.files.map((fileId) => filesById.get(fileId)).filter(Boolean).map((file) => ({
      id: file.id,
      kind: "file",
      label: file.path.split("/").pop(),
      description: `${file.language} · ${file.lineCount} lines · source location verified`,
      source: { path: file.path, startLine: 1, endLine: file.lineCount },
      provenance: "verified",
      children: (symbolsByFile.get(file.id) || []).map((symbol) => ({
        id: symbol.id,
        kind: "symbol",
        label: `${symbol.kind}: ${symbol.name}`,
        description: `${symbol.signature} · declaration line verified; end range is syntax-derived`,
        source: {
          path: symbol.source.path,
          startLine: symbol.source.startLine,
          endLine: symbol.source.startLine,
        },
        provenance: "verified",
        children: [],
      })),
    })),
  }));
  const componentNames = new Map(analysis.components.map((component) => [component.id, component.name]));
  const dependencyNodes = analysis.relationships.map((edge) => ({
    id: edge.id,
    kind: "dependency",
    label: `${edge.type}: ${componentNames.get(edge.sourceId) || edge.sourceId} → ${componentNames.get(edge.targetId) || edge.targetId}`,
    description: `${edge.provenance} · confidence ${Math.round(edge.confidence * 100)}% · ${sourceLabel(edge.source)}`,
    source: edge.source,
    provenance: edge.provenance,
    relationship: edge,
    children: [],
  }));

  const children = [
    {
      id: "system-architecture",
      kind: "section",
      label: "SYSTEM ARCHITECTURE",
      description: "Directory-grouped components and their source symbols.",
      children: componentNodes,
    },
    {
      id: "dependencies",
      kind: "section",
      label: "DEPENDENCIES",
      description: "Verified imports and inferred function calls.",
      children: dependencyNodes,
    },
  ].filter((section) => section.children.length);

  const root = {
    id: "repository",
    kind: "repository",
    label: repositoryName,
    description: `${analysis.repository.fileCount} files · ${analysis.symbols.length} symbols · ${analysis.relationships.length} relationships`,
    children,
  };
  const normalizedQuery = query.trim().toLowerCase();
  return normalizedQuery
    ? { ...root, children: children.map((section) => filterNode(section, normalizedQuery)).filter(Boolean) }
    : root;
}
