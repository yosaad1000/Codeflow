import { analyzeFiles, getSourceText } from "./analyzer.js";

const vscode = acquireVsCodeApi();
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

function setRepository(files, name, omittedCount = 0, providedAnalysis = null) {
  if (!files.length) {
    originalFiles = [];
    analysis = null;
    $("#repository-name").textContent = name;
    $("#repository-stats").textContent = "";
    $("#view-title").textContent = "No supported source files found";
    $("#view-description").textContent = "Open a workspace containing supported source or configuration files, then refresh.";
    searchInput.disabled = true;
    canvas.hidden = true;
    emptyCanvas.hidden = false;
    details.hidden = true;
    emptyDetails.hidden = false;
    $("#canvas-controls").hidden = true;
    $("#canvas-legend").hidden = true;
    return;
  }
  originalFiles = files;
  analysis = providedAnalysis || analyzeFiles(files, name);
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
  $("#view-description").textContent = omittedCount
    ? "Select a module to inspect its implementation and connections. Some files were omitted by the analysis limits."
    : "Select a module to inspect its implementation and connections.";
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

function render() {
  if (!analysis) return;
  canvas.replaceChildren();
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
  view = { level: "component", componentId: symbol.componentId, symbolId: id };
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
    <p class="source-location">${escapeHtml(file.path)} · ${file.lineCount} lines · Verified file range</p>
    <button class="detail-link" id="open-file-source" type="button">Open exact source range in editor</button>
    <pre class="source-code" id="file-source"></pre>
    <section class="detail-section"><h3>Symbols in this file</h3><div class="detail-list" id="file-symbols"></div></section>
  `);
  $("#open-file-source").addEventListener("click", () => requestSourceNavigation({
    path: file.path,
    startLine: 1,
    endLine: file.lineCount,
  }));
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
  showDetails(`
    <div class="detail-kicker">${escapeHtml(symbol.kind)} · Implementation</div>
    <h2 class="detail-title">${escapeHtml(symbol.name)}</h2>
    <div class="detail-signature">${escapeHtml(symbol.signature)}</div>
    <p class="detail-description">${symbol.kind === "function" ? "This operation is extracted from its source definition. The outline below is a heuristic summary of visible statements, not an AI explanation." : "This declaration is detected from source syntax; its domain role has not been inferred."}</p>
    ${symbol.kind === "function" ? `<section class="detail-section"><h3>Algorithm outline · heuristic</h3><div class="pseudocode">${symbol.pseudocode.map((step, index) => `<div class="pseudo-step"><b>${index + 1}.</b><span>${escapeHtml(step)}</span></div>`).join("")}</div></section>
      <section class="detail-section"><h3>Flow preview · inferred</h3><div class="detail-list">${flowMarkup(symbol.flowNodes)}</div></section>` : ""}
    <section class="detail-section"><h3>Connections</h3><div class="detail-list" id="symbol-connections"></div></section>
    <section class="detail-section"><h3>Source · ${escapeHtml(symbol.source.path)}</h3><p class="source-location">Declaration at line ${symbol.source.startLine} · verified; displayed end line ${symbol.source.endLine} is syntax-derived</p><button class="detail-link" id="source-file-link" type="button">Open verified declaration line in editor</button><pre class="source-code" id="symbol-source"></pre></section>
    <section class="detail-section"><h3>Analysis confidence</h3><div class="confidence"><span>Definition location</span><strong>Verified · parser pattern</strong></div><p class="detail-signature">${escapeHtml(symbol.complexity)}</p></section>
    ${annotationMarkup(symbol.id)}
  `);
  $("#symbol-source").textContent = source;
  $("#source-file-link").addEventListener("click", () => requestSourceNavigation({
    path: symbol.source.path,
    startLine: symbol.source.startLine,
    endLine: symbol.source.startLine,
  }));
  details.querySelectorAll(".flow-node[data-source-path]").forEach((item) => {
    item.addEventListener("click", () => requestSourceNavigation({
      path: item.dataset.sourcePath,
      startLine: Number(item.dataset.startLine),
      endLine: Number(item.dataset.endLine),
    }));
  });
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
    return `${index ? '<div class="flow-arrow">↓</div>' : ""}<button type="button" class="flow-node ${branch ? "branch" : ""}" data-source-path="${escapeHtml(node.source.path)}" data-start-line="${node.source.startLine}" data-end-line="${node.source.endLine}">${escapeHtml(node.label)} · L${node.source.startLine}</button>`;
  }).join("");
}

function requestSourceNavigation(source) {
  vscode.postMessage({ type: "navigate", source });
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
  return `<section class="detail-section"><h3>Your annotation</h3><textarea class="annotation" id="annotation" placeholder="Add a note or correction for your team…"></textarea><div class="annotation-status" id="annotation-status">Saved locally for this repository.</div></section>`;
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

$("#demo-button").addEventListener("click", () => setRepository(demoFiles, "Sample service"));
$("#empty-demo-button").addEventListener("click", () => setRepository(demoFiles, "Sample service"));
$("#refresh-button").addEventListener("click", () => vscode.postMessage({ type: "refresh" }));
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
window.addEventListener("message", (event) => {
  if (event.data && event.data.type === "workspace" && Array.isArray(event.data.files)) {
    setRepository(event.data.files, event.data.name, event.data.omittedCount, event.data.analysis);
    focusTarget(event.data.focus);
  }
});
vscode.postMessage({ type: "ready" });

function focusTarget(target) {
  if (!target || !analysis) return;
  if (target.kind === "component") {
    selectComponent(target.id);
  } else if (target.kind === "symbol") {
    selectSymbol(target.id);
  } else if (target.kind === "file") {
    const file = analysis.files.find((item) => item.path === target.source?.path);
    if (!file) return;
    selectComponent(file.componentId);
    showFileDetails(file);
  } else {
    view = { level: "system", componentId: null, symbolId: null };
    render();
    showEmptyDetails();
  }
}
