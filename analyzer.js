const LANGUAGE_BY_EXTENSION = {
  c: "C",
  cc: "C++",
  cpp: "C++",
  cs: "C#",
  go: "Go",
  h: "C/C++",
  java: "Java",
  js: "JavaScript",
  jsx: "JavaScript",
  mjs: "JavaScript",
  php: "PHP",
  py: "Python",
  rb: "Ruby",
  rs: "Rust",
  sh: "Shell",
  sql: "SQL",
  ts: "TypeScript",
  tsx: "TypeScript",
  html: "HTML",
  css: "CSS",
  json: "JSON",
  md: "Markdown",
  toml: "TOML",
  yaml: "YAML",
  yml: "YAML",
  vue: "Vue",
};

const IGNORED_PATH_PARTS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "coverage",
  ".next",
  "vendor",
  "__pycache__",
]);

function extensionOf(path) {
  return path.split(".").pop().toLowerCase();
}

function cleanPath(path) {
  return path.replace(/\\/g, "/").replace(/^\.?\//, "");
}

function sourceReference(file, startLine, endLine) {
  return { path: file.path, startLine, endLine };
}

function extractImports(file) {
  const imports = [];
  const patterns = [
    /\b(?:import|export)\s+(?:[^'"]*?\s+from\s+)?["']([^"']+)["']/g,
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
    /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g,
  ];

  if (["JavaScript", "TypeScript", "Vue"].includes(file.language)) {
    for (const pattern of patterns) {
      for (const match of file.content.matchAll(pattern)) {
        if (match[1].startsWith(".")) {
          imports.push({ target: match[1], line: lineAt(file.content, match.index) });
        }
      }
    }
  }

  if (file.language === "Python") {
    const pythonImport = /^\s*(?:from\s+([\w.]+)\s+import|import\s+([\w.]+))/gm;
    for (const match of file.content.matchAll(pythonImport)) {
      const target = match[1] || match[2];
      if (target) {
        imports.push({ target: target.replace(/\./g, "/"), line: lineAt(file.content, match.index) });
      }
    }
  }

  return imports;
}

function lineAt(text, index) {
  return text.slice(0, index).split("\n").length;
}

function findEndLine(lines, startIndex, language) {
  const start = lines[startIndex];
  if (language === "Python") {
    const indentation = start.match(/^\s*/)[0].length;
    for (let index = startIndex + 1; index < lines.length; index += 1) {
      if (lines[index].trim() && lines[index].match(/^\s*/)[0].length <= indentation) {
        return index;
      }
    }
    return lines.length;
  }

  let depth = 0;
  let opened = false;
  for (let index = startIndex; index < lines.length; index += 1) {
    for (const character of lines[index]) {
      if (character === "{") {
        opened = true;
        depth += 1;
      } else if (character === "}") {
        depth -= 1;
        if (opened && depth === 0) return index + 1;
      }
    }
  }
  return startIndex + 1;
}

function extractSymbols(file) {
  if (!["JavaScript", "TypeScript", "Python"].includes(file.language)) return [];

  const lines = file.content.split("\n");
  const definitions = [];
  const patterns = file.language === "Python"
    ? [
        { kind: "function", regex: /^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(([^)]*)\)/ },
        { kind: "class", regex: /^\s*class\s+([A-Za-z_]\w*)\s*(?:\(([^)]*)\))?/ },
      ]
    : [
        { kind: "function", regex: /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(([^)]*)\)/ },
        { kind: "function", regex: /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\(([^)]*)\)|([A-Za-z_$][\w$]*))\s*=>/ },
        { kind: "type", regex: /^\s*(?:export\s+)?(?:interface|type)\s+([A-Za-z_$][\w$]*)/ },
        { kind: "class", regex: /^\s*(?:export\s+)?class\s+([A-Za-z_$][\w$]*)/ },
      ];

  lines.forEach((line, index) => {
    for (const { kind, regex } of patterns) {
      const match = regex.exec(line);
      if (!match) continue;

      const endLine = findEndLine(lines, index, file.language);
      definitions.push({
        id: `symbol:${file.path}:${match[1]}:${index + 1}`,
        name: match[1],
        kind,
        signature: kind === "function" ? `${match[1]}(${(match[2] || match[3] || "").trim()})` : match[1],
        fileId: file.id,
        componentId: file.componentId,
        source: sourceReference(file, index + 1, endLine),
        provenance: "verified",
        confidence: 1,
        code: lines.slice(index, endLine).join("\n"),
      });
      break;
    }
  });
  return definitions;
}

function summarizeStatement(line) {
  const statement = line.trim().replace(/;$/, "");
  if (!statement || statement.startsWith("//") || statement.startsWith("#") || statement.startsWith("*")) return null;
  if (/^(?:\{|\}|\(|\)|\[|\]|,|;)+$/.test(statement)) return null;
  if (/^(?:export\s+)?(?:async\s+)?(?:function|def|class|interface|type)\b/.test(statement)) return null;
  if (/^(?:if|else\s+if|elif)\b/.test(statement)) {
    const condition = statement.replace(/^(?:if|else\s+if|elif)\s*/, "").replace(/^[({\s]+|[)}:{\s]+$/g, "");
    return `Check whether ${condition} is true`;
  }
  if (/^(?:else|finally)\b/.test(statement)) return "Continue through the alternate path";
  if (/^for\b/.test(statement)) {
    const loop = statement.replace(/^for\s*/, "").replace(/^[({\s]+|[)}:{\s]+$/g, "");
    const iteration = loop.match(/^(?:(?:const|let|var)\s+)?(.+?)\s+(?:of|in)\s+(.+)$/);
    return iteration ? `For each ${iteration[1]} in ${iteration[2]}` : `Repeat for ${loop}`;
  }
  if (/^while\b/.test(statement)) {
    const condition = statement.replace(/^while\s*/, "").replace(/^[({\s]+|[)}:{\s]+$/g, "");
    return `Repeat while ${condition}`;
  }
  if (/^(?:return|yield)\b/.test(statement)) return `Return ${statement.replace(/^(?:return|yield)\s*/, "") || "the current result"}`;
  if (/^(?:throw|raise)\b/.test(statement)) return `Raise an error: ${statement.replace(/^(?:throw|raise)\s*/, "")}`;
  if (/^(?:try)\b/.test(statement)) return "Run the following steps and handle any errors";
  if (/^(?:catch|except)\b/.test(statement)) return "Handle the error from the preceding operation";
  const call = statement.match(/(?:await\s+)?([A-Za-z_$][\w$]*)\s*\(/);
  if (call) return `Call ${call[1]} with the values available here`;
  const assignment = statement.match(/(?:const|let|var)?\s*([A-Za-z_$][\w$]*)\s*=/);
  if (assignment) return `Compute ${assignment[1]} from the expression`;
  return "Perform the operation described by this statement";
}

function flowNodeType(statement) {
  if (/^(?:if|else\s+if|elif|else)\b/.test(statement)) return "branch";
  if (/^(?:for|while)\b/.test(statement)) return "loop";
  if (/^(?:return|yield)\b/.test(statement)) return "return";
  if (/^(?:throw|raise)\b/.test(statement)) return "exception";
  if (/^(?:try|catch|except|finally)\b/.test(statement)) return "exception-handler";
  if (/\b[A-Za-z_$][\w$]*\s*\(/.test(statement)) return "call";
  return "step";
}

function createFlowNodes(code, source) {
  return code.split("\n").flatMap((line, index) => {
    const label = summarizeStatement(line);
    if (!label) return [];
    const lineNumber = source.startLine + index;
    return [{
      id: `flow:${source.path}:${lineNumber}`,
      kind: flowNodeType(line.trim()),
      label,
      source: sourceReference({ path: source.path }, lineNumber, lineNumber),
      confidence: 0.55,
      provenance: "inferred",
    }];
  });
}

function resolveImport(sourcePath, target, filePaths) {
  const base = sourcePath.split("/");
  base.pop();
  const parts = [...base, ...target.split("/")];
  const normalized = [];
  for (const part of parts) {
    if (part === "." || !part) continue;
    if (part === "..") normalized.pop();
    else normalized.push(part);
  }
  const stem = normalized.join("/");
  const candidates = [
    stem,
    ...[".ts", ".tsx", ".js", ".jsx", ".mjs", ".py", ".vue"].map((suffix) => `${stem}${suffix}`),
    ...["index.ts", "index.tsx", "index.js", "__init__.py"].map((name) => `${stem}/${name}`),
  ];
  return candidates.find((candidate) => filePaths.has(candidate)) || null;
}

function componentForPath(path) {
  const firstSegment = path.split("/")[0];
  return path.includes("/") ? firstSegment : "Root files";
}

export function analyzeFiles(inputFiles, repositoryName = "Repository") {
  const files = inputFiles
    .map(({ path, content }) => ({ path: cleanPath(path), content }))
    .filter(({ path }) => path && !path.split("/").some((part) => IGNORED_PATH_PARTS.has(part)))
    .map((file) => {
      const language = LANGUAGE_BY_EXTENSION[extensionOf(file.path)] || "Other";
      const componentName = componentForPath(file.path);
      return {
        ...file,
        id: `file:${file.path}`,
        language,
        componentName,
        componentId: `component:${componentName}`,
        lineCount: file.content.split("\n").length,
      };
    });

  const filePaths = new Set(files.map((file) => file.path));
  const componentsByName = new Map();
  for (const file of files) {
    const component = componentsByName.get(file.componentName) || {
      id: file.componentId,
      name: file.componentName,
      files: [],
      languages: new Set(),
      source: sourceReference(file, 1, file.lineCount),
    };
    component.files.push(file.id);
    component.languages.add(file.language);
    componentsByName.set(component.name, component);
  }

  const symbols = files.flatMap(extractSymbols);
  const relationships = [];
  for (const file of files) {
    for (const imported of extractImports(file)) {
      const targetPath = resolveImport(file.path, imported.target, filePaths);
      relationships.push({
        id: `import:${file.path}:${imported.line}:${imported.target}`,
        type: "imports",
        sourceId: file.componentId,
        targetId: targetPath ? `component:${componentForPath(targetPath)}` : `external:${imported.target}`,
        label: imported.target,
        confidence: targetPath ? 0.98 : 0.65,
        provenance: targetPath ? "verified" : "inferred",
        source: sourceReference(file, imported.line, imported.line),
      });
    }
  }

  const symbolsByName = new Map();
  for (const symbol of symbols) {
    const entries = symbolsByName.get(symbol.name) || [];
    entries.push(symbol);
    symbolsByName.set(symbol.name, entries);
  }
  for (const symbol of symbols.filter((item) => item.kind === "function")) {
    const calls = new Map();
    for (const match of symbol.code.matchAll(/\b([A-Za-z_$][\w$]*)\s*\(/g)) {
      if (!calls.has(match[1])) {
        const line = symbol.source.startLine + symbol.code.slice(0, match.index).split("\n").length - 1;
        calls.set(match[1], line);
      }
    }
    for (const [name, line] of calls) {
      const candidates = symbolsByName.get(name) || [];
      for (const candidate of candidates) {
        if (candidate.id === symbol.id || candidate.kind !== "function") continue;
        relationships.push({
          id: `calls:${symbol.id}:${candidate.id}`,
          type: "calls",
          sourceId: symbol.id,
          targetId: candidate.id,
          label: candidate.name,
          confidence: candidates.length === 1 ? 0.8 : 0.45,
          provenance: "inferred",
          source: sourceReference({ path: symbol.source.path }, line, line),
        });
      }
    }
  }

  const components = [...componentsByName.values()].map((component) => ({
    ...component,
    languages: [...component.languages].filter((language) => language !== "Other").sort(),
    symbolIds: symbols.filter((symbol) => symbol.componentId === component.id).map((symbol) => symbol.id),
    description: `${component.files.length} source ${component.files.length === 1 ? "file" : "files"} grouped by directory. Inspect symbols and imports to understand its role.`,
  }));
  const languageCounts = {};
  for (const file of files) {
    if (file.language !== "Other") languageCounts[file.language] = (languageCounts[file.language] || 0) + 1;
  }

  return {
    schemaVersion: "1.0",
    repository: {
      name: repositoryName,
      fileCount: files.length,
      analyzedAt: new Date().toISOString(),
      status: "current",
      languages: languageCounts,
    },
    components,
    files: files.map(({ content, componentName, ...file }) => file),
    symbols: symbols.map(({ code, ...symbol }) => {
      const flowNodes = symbol.kind === "function" ? createFlowNodes(code, symbol.source) : [];
      return {
        ...symbol,
        pseudocode: symbol.kind === "function"
          ? (flowNodes.length ? flowNodes.slice(0, 12).map((node) => node.label) : ["No supported implementation steps were detected."])
          : [],
        flowNodes,
        complexity: "Not estimated: input bounds and runtime behavior are not known.",
      };
    }),
    relationships,
  };
}

export function getSourceText(inputFiles, reference) {
  const file = inputFiles.find((item) => cleanPath(item.path) === reference.path);
  if (!file) return "";
  const lines = file.content.split("\n");
  return lines.slice(reference.startLine - 1, reference.endLine).join("\n");
}
