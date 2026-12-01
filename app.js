import { analyzeFiles, getSourceText } from "./analyzer.js";

const $ = (selector) => document.querySelector(selector);
const canvas = $("#architecture-canvas");
const canvasWrap = $("#canvas-wrap");
const details = $("#detail-content");
const emptyDetails = $("#details-empty");
const emptyCanvas = $("#canvas-empty");
const searchInput = $("#search-input");
const svg = "http://www.w3.org/2000/svg";

const demoFiles = [
  {
    path: "src/main.js",
    content: `import { startServer } from "./server.js";
import { loadConfig } from "./config.js";

async function main() {
  const config = loadConfig();
  await startServer(config);
}

main();`,
  },
  {
    path: "src/server.js",
    content: `import { createRouter } from "./routes.js";

export async function startServer(config) {
  const router = createRouter(config);
  if (!config.port) {
    throw new Error("Missing port");
  }
  await listen(router, config.port);
  return router;
}

function listen(router, port) {
  return router.listen(port);
}`,
  },
  {
    path: "src/routes.js",
    content: `export function createRouter(config) {
  const routes = [];
  for (const route of config.routes) {
    routes.push(registerRoute(route));
  }
  return routes;
}

function registerRoute(route) {
  return { path: route.path, handler: route.handler };
}`,
  },
  {
    path: "src/config.js",
    content: `export function loadConfig() {
  const port = Number(process.env.PORT || 3000);
  const routes = readRoutes();
  return { port, routes };
}

function readRoutes() {
  return [{ path: "/", handler: "home" }];
}`,
  },
  {
    path: "tests/server.test.js",
    content: `import { startServer } from "../src/server.js";

function startsWithConfiguredPort() {
  if (!process.env.PORT) {
    return false;
  }
  return startServer({ port: process.env.PORT, routes: [] });
}`,
  },
];
const SOURCE_EXTENSIONS = new Set([
  "c", "cc", "cpp", "cs", "css", "go", "h", "html", "java", "js", "jsx", "json",
  "md", "mjs", "php", "py", "rb", "rs", "sh", "sql", "toml", "ts", "tsx", "vue", "yaml", "yml",
]);
const MAX_FILE_BYTES = 1_000_000;
const MAX_TOTAL_BYTES = 30_000_000;
const MAX_FILES = 2_500;

let originalFiles = [];
let analysis = null;
let view = { level: "system", componentId: null, symbolId: null };
let transform = { x: 0, y: 0, scale: 1 };
let drag = null;

function escapeHtml(value = "") {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);
}

function setRepository(files, name) {
  originalFiles = files;
  analysis = analyzeFiles(files, name);
  view = { level: "system", componentId: null, symbolId: null };
  transform = { x: 0, y: 0, scale: 1 };
  $("#repository-name").textContent = name;
  $("#repository-stats").textContent = `${analysis.repository.fileCount} files · ${analysis.symbols.length} symbols`;
  searchInput.disabled = false;
  emptyCanvas.hidden = true;
  canvas.removeAttribute("hidden");
  $("#canvas-controls").hidden = false;
  $("#canvas-legend").hidden = false;
  $("#view-title").textContent = "System architecture";
  $("#view-description").textContent = "Select a module to inspect its implementation and connections.";
  render();
}

function node(name, x, y, width, height, options = {}) {
  const group = document.createElementNS(svg, "g");
  group.setAttribute("class", `map-node ${options.selected ? "selected" : ""}`);
  group.setAttribute("transform", `translate(${x},${y})`);
  group.setAttribute("tabindex", "0");
  group.setAttribute("role", "button");
  group.setAttribute("aria-label", `${options.kind}: ${name}`);

  const rect = document.createElementNS(svg, "rect");
  rect.setAttribute("width", width);
  rect.setAttribute("height", height);
  rect.setAttribute("rx", options.kind === "Component" ? "11" : "9");
  rect.setAttribute("class", options.selected ? "node-rect node-selected" : "node-rect");
  group.append(rect);

  const marker = document.createElementNS(svg, "circle");
  marker.setAttribute("cx", "18");
  marker.setAttribute("cy", "19");
  marker.setAttribute("r", "4");
  marker.setAttribute("class", `node-marker ${options.kind === "Function" ? "function-marker" : ""}`);
  group.append(marker);

  const title = document.createElementNS(svg, "text");
  title.setAttribute("x", "31");
  title.setAttribute("y", "22");
  title.setAttribute("class", "node-title");
  title.textContent = name;
  group.append(title);

  const subtitle = document.createElementNS(svg, "text");
  subtitle.setAttribute("x", "31");
  subtitle.setAttribute("y", "43");
  subtitle.setAttribute("class", "node-subtitle");
  subtitle.textContent = options.subtitle || options.kind;
  group.append(subtitle);
  return group;
}

function addCanvasStyles() {
  const style = document.createElementNS(svg, "style");
  style.textContent = `
    .map-node { cursor: pointer; outline: none; }
    .node-rect { fill: #1a2230; stroke: #344153; stroke-width: 1.2; transition: stroke .15s, fill .15s; }
    .map-node:hover .node-rect, .map-node:focus .node-rect { fill: #202c3a; stroke: #79dcb0; }
    .node-selected { fill: #1c302c; stroke: #73e0b0; }
    .node-marker { fill: #73e0b0; }
    .function-marker { fill: #a88bff; }
    .node-title { fill: #e4e9f1; font: 600 12px "DM Sans", sans-serif; }
    .node-subtitle { fill: #8c9aad; font: 10px "DM Mono", monospace; }
    .edge { stroke: #5cbd93; stroke-width: 1.2; opacity: .7; fill: none; }
    .edge-inferred { stroke: #a884d8; stroke-dasharray: 4 4; opacity: .68; }
    .edge-label { fill: #8190a4; font: 9px "DM Mono", monospace; }
    .repo-title { fill: #abb8ca; font: 10px "DM Mono", monospace; letter-spacing: .7px; }
    .canvas-frame { fill: none; }
    .empty-message { fill: #8d9aae; font: 12px "DM Sans", sans-serif; }
  `;
  canvas.append(style);
}

function render() {
  if (!analysis) return;
  canvas.replaceChildren();
  addCanvasStyles();
  const width = Math.max(640, canvasWrap.clientWidth);
  const height = Math.max(420, canvasWrap.clientHeight);
  canvas.setAttribute("viewBox", `0 0 ${width} ${height}`);
  const root = document.createElementNS(svg, "g");
  root.setAttribute("transform", `translate(${transform.x} ${transform.y}) scale(${transform.scale})`);
  canvas.append(root);
  const query = searchInput.value.trim().toLowerCase();

  if (view.level === "system") {
    $("#view-title").textContent = "System architecture";
    $("#view-description").textContent = "Select a module to inspect its implementation and connections.";
    renderSystem(root, width, height, query);
  } else {
    const component = analysis.components.find((item) => item.id === view.componentId);
    if (view.symbolId) {
      $("#view-title").textContent = "Implementation detail";
      $("#view-description").textContent = "Trace the function outline, inferred connections, and exact source range.";
    } else {
      $("#view-title").textContent = component ? `Module: ${component.name}` : "Component symbols";
      $("#view-description").textContent = "Select a symbol to inspect its algorithm outline and source implementation.";
    }
    renderComponent(root, width, height, query);
  }
  updateBreadcrumbs();
  installDragBehavior();
}

function renderSystem(root, width, height, query) {
  const components = analysis.components.filter((component) => (
    !query || component.name.toLowerCase().includes(query)
      || component.files.some((id) => analysis.files.find((file) => file.id === id)?.path.toLowerCase().includes(query))
      || component.symbolIds.some((id) => analysis.symbols.find((symbol) => symbol.id === id)?.name.toLowerCase().includes(query))
  ));
  if (!components.length) {
    addEmptyMessage(root, width, height, "No modules or symbols match this search.");
    return;
  }

  const columns = Math.max(1, Math.min(3, Math.floor((width - 100) / 230)));
  const gapX = Math.min(70, (width - columns * 205 - 100) / Math.max(columns - 1, 1));
  const gapY = 75;
  const nodeWidth = Math.min(220, (width - 100 - gapX * (columns - 1)) / columns);
  const startX = Math.max(30, (width - (columns * nodeWidth + (columns - 1) * gapX)) / 2);
  const rows = Math.ceil(components.length / columns);
  const startY = Math.max(90, (height - rows * 76 - (rows - 1) * gapY) / 2);
  const positions = new Map();
  components.forEach((component, index) => {
    const column = index % columns;
    const row = Math.floor(index / columns);
    positions.set(component.id, {
      x: startX + column * (nodeWidth + gapX),
      y: startY + row * (76 + gapY),
      component,
    });
  });

  const relationships = analysis.relationships.filter((edge) => (
    edge.type === "imports" && positions.has(edge.sourceId) && positions.has(edge.targetId)
      && edge.sourceId !== edge.targetId
  ));
  const drawnEdges = new Set();
  for (const edge of relationships) {
    const pair = `${edge.sourceId}:${edge.targetId}`;
    if (drawnEdges.has(pair)) continue;
    drawnEdges.add(pair);
    const source = positions.get(edge.sourceId);
    const target = positions.get(edge.targetId);
    addEdge(root, source.x + nodeWidth / 2, source.y + 55, target.x + nodeWidth / 2, target.y, edge.provenance);
  }

  addText(root, width / 2, Math.max(35, startY - 43), analysis.repository.name.toUpperCase(), "repo-title", "middle");
  components.forEach((component) => {
    const position = positions.get(component.id);
    const languages = component.languages.slice(0, 2).join(" · ") || "Mixed / configuration";
    const element = node(component.name, position.x, position.y, nodeWidth, 56, {
      kind: "Component",
      subtitle: `${component.files.length} files · ${languages}`,
    });
    element.addEventListener("click", () => selectComponent(component.id));
    element.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") selectComponent(component.id);
    });
    root.append(element);
  });

  const counts = `${analysis.components.length} modules · ${analysis.symbols.length} symbols · ${analysis.relationships.filter((edge) => edge.type === "imports").length} import references`;
  addText(root, width / 2, height - 23, counts, "node-subtitle", "middle");
}

function renderComponent(root, width, height, query) {
  const component = analysis.components.find((item) => item.id === view.componentId);
  if (!component) {
    view = { level: "system", componentId: null, symbolId: null };
    return renderSystem(root, width, height, query);
  }
  const symbols = component.symbolIds.map((id) => analysis.symbols.find((symbol) => symbol.id === id)).filter(Boolean);
  const visible = symbols.filter((symbol) => !query || symbol.name.toLowerCase().includes(query) || symbol.source.path.toLowerCase().includes(query));
  if (!visible.length) {
    addEmptyMessage(root, width, height, "No symbols matched. Select a source file from the details panel.");
    return;
  }
  const columns = Math.max(1, Math.min(3, Math.floor((width - 100) / 230)));
  const nodeWidth = Math.min(220, (width - 90) / columns);
  const gapX = Math.max(18, (width - 70 - nodeWidth * columns) / Math.max(columns - 1, 1));
  const gapY = 42;
  const startX = Math.max(30, (width - (columns * nodeWidth + (columns - 1) * gapX)) / 2);
  const rows = Math.ceil(visible.length / columns);
  const startY = Math.max(75, (height - rows * 56 - (rows - 1) * gapY) / 2);
  const positions = new Map();
  visible.forEach((symbol, index) => {
    const column = index % columns;
    const row = Math.floor(index / columns);
    positions.set(symbol.id, { x: startX + column * (nodeWidth + gapX), y: startY + row * (56 + gapY) });
  });

  for (const edge of analysis.relationships.filter((item) => item.type === "calls" && positions.has(item.sourceId) && positions.has(item.targetId))) {
    const source = positions.get(edge.sourceId);
    const target = positions.get(edge.targetId);
    addEdge(root, source.x + nodeWidth / 2, source.y + 56, target.x + nodeWidth / 2, target.y, "inferred");
  }
  addText(root, width / 2, Math.max(30, startY - 35), component.name.toUpperCase(), "repo-title", "middle");
  visible.forEach((symbol) => {
    const position = positions.get(symbol.id);
    const element = node(symbol.name, position.x, position.y, nodeWidth, 56, {
      kind: symbol.kind === "function" ? "Function" : symbol.kind,
      selected: view.symbolId === symbol.id,
      subtitle: `${symbol.kind} · ${symbol.source.path.split("/").pop()}:${symbol.source.startLine}`,
    });
    element.addEventListener("click", () => selectSymbol(symbol.id));
    element.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") selectSymbol(symbol.id);
    });
    root.append(element);
  });
}

function addText(parent, x, y, text, className, anchor = "start") {
  const element = document.createElementNS(svg, "text");
  element.setAttribute("x", x);
  element.setAttribute("y", y);
  element.setAttribute("text-anchor", anchor);
  element.setAttribute("class", className);
  element.textContent = text;
  parent.append(element);
}

function addEdge(parent, x1, y1, x2, y2, provenance = "verified") {
  const path = document.createElementNS(svg, "path");
  const midY = (y1 + y2) / 2;
  path.setAttribute("d", `M ${x1} ${y1} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${y2}`);
  path.setAttribute("class", `edge ${provenance === "inferred" ? "edge-inferred" : ""}`);
  parent.append(path);
}

function addEmptyMessage(parent, width, height, message) {
  addText(parent, width / 2, height / 2, message, "empty-message", "middle");
}

function updateBreadcrumbs() {
  const crumbs = $("#breadcrumbs");
  crumbs.replaceChildren();
  const root = document.createElement("button");
  root.textContent = analysis.repository.name;
  root.addEventListener("click", () => {
    view = { level: "system", componentId: null, symbolId: null };
    render();
    showEmptyDetails();
  });
  crumbs.append(root);
  if (view.componentId) {
    const component = analysis.components.find((item) => item.id === view.componentId);
    addCrumbDivider(crumbs);
    const item = document.createElement("button");
    item.textContent = component?.name || "Component";
    item.className = view.symbolId ? "" : "crumb-current";
    item.addEventListener("click", () => {
      view.symbolId = null;
      render();
      showComponentDetails(view.componentId);
    });
    crumbs.append(item);
  }
  if (view.symbolId) {
    const symbol = analysis.symbols.find((item) => item.id === view.symbolId);
    addCrumbDivider(crumbs);
    const item = document.createElement("span");
    item.className = "crumb-current";
    item.textContent = symbol?.name || "Symbol";
    crumbs.append(item);
  }
}

function addCrumbDivider(parent) {
  const divider = document.createElement("span");
  divider.textContent = "/";
  parent.append(divider);
}

function selectComponent(id) {
  view = { level: "component", componentId: id, symbolId: null };
  render();
  showComponentDetails(id);
}

function selectSymbol(id) {
  const symbol = analysis.symbols.find((item) => item.id === id);
  if (!symbol) return;
  view.symbolId = id;
  render();
  showSymbolDetails(symbol);
}

function showEmptyDetails() {
  details.hidden = true;
  emptyDetails.hidden = false;
}

function showDetails(html) {
  emptyDetails.hidden = true;
  details.hidden = false;
  details.innerHTML = html;
}

function symbolsOf(component) {
  return component.symbolIds.map((id) => analysis.symbols.find((symbol) => symbol.id === id)).filter(Boolean);
}

function showComponentDetails(id) {
  const component = analysis.components.find((item) => item.id === id);
  if (!component) return;
  const componentSymbols = symbolsOf(component);
  const incoming = analysis.relationships.filter((edge) => edge.type === "imports" && edge.targetId === id && edge.sourceId !== id);
  const outgoing = analysis.relationships.filter((edge) => edge.type === "imports" && edge.sourceId === id && edge.targetId !== id);
  showDetails(`
    <div class="detail-kicker">Component · directory group</div>
    <h2 class="detail-title">${escapeHtml(component.name)}</h2>
    <div class="detail-signature">${component.files.length} source files · ${componentSymbols.length} symbols</div>
    <p class="detail-description">${escapeHtml(component.description)}</p>
    <section class="detail-section"><h3>Languages</h3><div class="tag-list">${(component.languages.length ? component.languages : ["Other"]).map((item) => `<span class="tag">${escapeHtml(item)}</span>`).join("")}</div></section>
    <section class="detail-section"><h3>Symbols (${componentSymbols.length})</h3><div class="detail-list" id="component-symbol-list"></div></section>
    <section class="detail-section"><h3>Imports (${outgoing.length}) · Imported by (${incoming.length})</h3><div class="detail-list" id="component-dependency-list"></div></section>
    <section class="detail-section"><h3>Source files (${component.files.length})</h3><div class="detail-list" id="component-file-list"></div></section>
    ${annotationMarkup(component.id)}
  `);
  const symbolList = $("#component-symbol-list");
  if (!componentSymbols.length) symbolList.innerHTML = '<span class="detail-signature">No symbols detected for supported languages in this directory.</span>';
  componentSymbols.forEach((symbol) => {
    symbolList.append(makeDetailLink(`${symbol.kind} · ${symbol.name}`, () => selectSymbol(symbol.id)));
  });

  const dependencies = [...outgoing, ...incoming];
  const dependencyList = $("#component-dependency-list");
  if (!dependencies.length) dependencyList.innerHTML = '<span class="detail-signature">No local import links detected.</span>';
  dependencies.forEach((edge) => {
    const targetId = edge.sourceId === id ? edge.targetId : edge.sourceId;
    const target = analysis.components.find((item) => item.id === targetId);
    const name = target ? target.name : edge.label;
    const direction = edge.sourceId === id ? "imports" : "used by";
    dependencyList.append(makeDetailLink(`${direction} · ${name} · ${edge.provenance}`, target ? () => selectComponent(target.id) : null));
  });

  const fileList = $("#component-file-list");
  component.files.forEach((fileId) => {
    const file = analysis.files.find((item) => item.id === fileId);
    if (file) fileList.append(makeDetailLink(file.path, () => showFileDetails(file)));
  });
  bindAnnotation(component.id);
}

function showFileDetails(file) {
  const source = getSourceText(originalFiles, { path: file.path, startLine: 1, endLine: Math.min(file.lineCount, 120) });
  showDetails(`
    <div class="detail-kicker">${escapeHtml(file.language)} · Source file</div>
    <h2 class="detail-title">${escapeHtml(file.path.split("/").pop())}</h2>
    <p class="source-location">${escapeHtml(file.path)} · ${file.lineCount} lines</p>
    <pre class="source-code" id="file-source"></pre>
    <section class="detail-section"><h3>Symbols in this file</h3><div class="detail-list" id="file-symbols"></div></section>
  `);
  $("#file-source").textContent = source;
  const list = $("#file-symbols");
  const fileSymbols = analysis.symbols.filter((symbol) => symbol.fileId === file.id);
  if (!fileSymbols.length) list.innerHTML = '<span class="detail-signature">No symbols detected for this language.</span>';
  fileSymbols.forEach((symbol) => list.append(makeDetailLink(`${symbol.kind} · ${symbol.name}`, () => selectSymbol(symbol.id))));
}

function showSymbolDetails(symbol) {
  const component = analysis.components.find((item) => item.id === symbol.componentId);
  const source = getSourceText(originalFiles, symbol.source);
  const calls = analysis.relationships.filter((edge) => edge.type === "calls" && edge.sourceId === symbol.id);
  const callers = analysis.relationships.filter((edge) => edge.type === "calls" && edge.targetId === symbol.id);
  const sourceFile = analysis.files.find((item) => item.id === symbol.fileId);
  showDetails(`
    <div class="detail-kicker">${escapeHtml(symbol.kind)} · Implementation</div>
    <h2 class="detail-title">${escapeHtml(symbol.name)}</h2>
    <div class="detail-signature">${escapeHtml(symbol.signature)}</div>
    <p class="detail-description">${symbol.kind === "function" ? "This operation is extracted from its source definition. The outline below is a heuristic summary of visible statements, not an AI explanation." : "This declaration is detected from source syntax; its domain role has not been inferred."}</p>
    ${symbol.kind === "function" ? `<section class="detail-section"><h3>Algorithm outline · heuristic</h3><div class="pseudocode">${symbol.pseudocode.map((step, index) => `<div class="pseudo-step"><b>${index + 1}.</b><span>${escapeHtml(step)}</span></div>`).join("")}</div></section>
      <section class="detail-section"><h3>Flow preview</h3><div class="detail-list">${flowMarkup(symbol.pseudocode)}</div></section>` : ""}
    <section class="detail-section"><h3>Connections</h3><div class="detail-list" id="symbol-connections"></div></section>
    <section class="detail-section"><h3>Source · lines ${symbol.source.startLine}–${symbol.source.endLine}</h3><p class="source-location"><button id="source-file-link" type="button">${escapeHtml(symbol.source.path)}</button> <span>↗</span></p><pre class="source-code" id="symbol-source"></pre></section>
    <section class="detail-section"><h3>Analysis confidence</h3><div class="confidence"><span>Definition location</span><strong>Verified · parser pattern</strong></div><p class="detail-signature">${escapeHtml(symbol.complexity)}</p></section>
    ${annotationMarkup(symbol.id)}
  `);
  $("#symbol-source").textContent = source;
  $("#source-file-link").addEventListener("click", () => sourceFile && showFileDetails(sourceFile));
  const connectionList = $("#symbol-connections");
  const related = [
    ...callers.map((edge) => ({ symbolId: edge.sourceId, label: `called by · ${edge.label}`, edge })),
    ...calls.map((edge) => ({ symbolId: edge.targetId, label: `calls · ${edge.label}`, edge })),
  ];
  if (!related.length) connectionList.innerHTML = '<span class="detail-signature">No statically recognized function calls.</span>';
  related.forEach(({ symbolId, label, edge }) => {
    const target = analysis.symbols.find((item) => item.id === symbolId);
    if (target) connectionList.append(makeDetailLink(`${label} · ${Math.round(edge.confidence * 100)}% inferred`, () => selectSymbol(target.id)));
  });
  bindAnnotation(symbol.id);
}

function flowMarkup(nodes) {
  return nodes.slice(0, 7).map((node, index) => {
    const branch = ["branch", "loop", "exception", "exception-handler"].includes(node.kind);
    return `${index ? '<div class="flow-arrow">↓</div>' : ""}<div class="flow-node ${branch ? "branch" : ""}">${escapeHtml(node.label)}</div>`;
  }).join("");
}

function makeDetailLink(label, action) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "detail-link";
  button.innerHTML = `<span class="arrow">↳</span><span>${escapeHtml(label)}</span>`;
  if (action) button.addEventListener("click", action);
  else button.disabled = true;
  return button;
}

function annotationMarkup(id) {
  return `<section class="detail-section"><h3>Your annotation</h3><textarea class="annotation" id="annotation" placeholder="Add a note or correction for your team…"></textarea><div class="annotation-status" id="annotation-status">Saved in this browser for this repository.</div></section>`;
}

function annotationKey(id) {
  return `codeflow:annotation:${analysis.repository.name}:${id}`;
}

function bindAnnotation(id) {
  const field = $("#annotation");
  if (!field) return;
  const key = annotationKey(id);
  field.value = localStorage.getItem(key) || "";
  field.addEventListener("input", () => {
    localStorage.setItem(key, field.value);
    $("#annotation-status").textContent = "Annotation saved locally.";
  });
}

function fitCanvas() {
  transform = { x: 0, y: 0, scale: 1 };
  render();
}

function installDragBehavior() {
  canvas.onpointerdown = (event) => {
    if (event.target.closest(".map-node")) return;
    drag = { x: event.clientX, y: event.clientY, originX: transform.x, originY: transform.y };
    canvas.setPointerCapture(event.pointerId);
  };
  canvas.onpointermove = (event) => {
    if (!drag) return;
    transform.x = drag.originX + event.clientX - drag.x;
    transform.y = drag.originY + event.clientY - drag.y;
    const group = canvas.querySelector("g");
    if (group) group.setAttribute("transform", `translate(${transform.x} ${transform.y}) scale(${transform.scale})`);
  };
  canvas.onpointerup = () => { drag = null; };
  canvas.onwheel = (event) => {
    event.preventDefault();
    const scale = Math.min(1.7, Math.max(.65, transform.scale + (event.deltaY < 0 ? .08 : -.08)));
    transform.scale = scale;
    const group = canvas.querySelector("g");
    if (group) group.setAttribute("transform", `translate(${transform.x} ${transform.y}) scale(${transform.scale})`);
  };
}

async function readRepository(fileList) {
  const eligible = [...fileList].filter((file) => {
    const extension = file.name.split(".").pop().toLowerCase();
    return file.webkitRelativePath && file.size <= MAX_FILE_BYTES && SOURCE_EXTENSIONS.has(extension)
      && !file.webkitRelativePath.split("/").some((part) => [".git", "node_modules", "dist", "build", "coverage", ".next", "vendor", "__pycache__"].includes(part));
  });
  const candidates = [];
  let totalBytes = 0;
  for (const file of eligible) {
    if (candidates.length >= MAX_FILES || totalBytes + file.size > MAX_TOTAL_BYTES) break;
    candidates.push(file);
    totalBytes += file.size;
  }
  if (!candidates.length) {
    $("#view-description").textContent = "No supported text files found. Try a repository with JavaScript, TypeScript, Python, or common source/config files.";
    return;
  }
  const skippedCount = eligible.length - candidates.length;
  $("#view-description").textContent = `Reading ${candidates.length} files locally${skippedCount ? ` · ${skippedCount} omitted by analysis limits` : ""}…`;
  const rootName = candidates[0].webkitRelativePath.split("/")[0] || "Repository";
  const files = await Promise.all(candidates.map(async (file) => ({
    path: file.webkitRelativePath.split("/").slice(1).join("/"),
    content: await file.text(),
  })));
  setRepository(files.filter((file) => file.path), rootName);
  $("#view-description").textContent = skippedCount
    ? `Select a module to inspect its implementation and connections. ${skippedCount} files were omitted by the 2,500-file / 30 MB limit.`
    : "Select a module to inspect its implementation and connections.";
}

$("#repository-input").addEventListener("change", (event) => readRepository(event.target.files));
$("#demo-button").addEventListener("click", () => setRepository(demoFiles, "Sample service"));
$("#empty-demo-button").addEventListener("click", () => setRepository(demoFiles, "Sample service"));
$("#search-input").addEventListener("input", render);
$("#zoom-in").addEventListener("click", () => {
  transform.scale = Math.min(1.7, transform.scale + .15);
  render();
});
$("#zoom-out").addEventListener("click", () => {
  transform.scale = Math.max(.65, transform.scale - .15);
  render();
});
$("#zoom-fit").addEventListener("click", fitCanvas);
document.addEventListener("keydown", (event) => {
  if (event.key === "/" && !["INPUT", "TEXTAREA"].includes(document.activeElement.tagName)) {
    event.preventDefault();
    searchInput.focus();
  }
  if (event.key === "Escape" && document.activeElement === searchInput) {
    searchInput.value = "";
    searchInput.blur();
    render();
  }
});
window.addEventListener("resize", render);
