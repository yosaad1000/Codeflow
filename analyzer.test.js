import test from "node:test";
import assert from "node:assert/strict";

import { analyzeFiles, getSourceText } from "./analyzer.js";

test("resolves relative imports to verified component relationships", () => {
  const analysis = analyzeFiles([
    { path: "src/entry.js", content: 'import { run } from "./services/runner.js";\nrun();' },
    { path: "src/services/runner.js", content: "export function run() {\n  return true;\n}" },
    { path: "src/external.js", content: 'import client from "some-package";' },
  ], "fixture");

  const edge = analysis.relationships.find((item) => item.type === "imports");
  assert.equal(edge.provenance, "verified");
  assert.equal(edge.targetId, "component:src");
  assert.deepEqual(edge.source, { path: "src/entry.js", startLine: 1, endLine: 1 });
  assert.equal(analysis.relationships.length, 1);
});

test("extracts function symbols, useful outline steps, calls, and exact source lines", () => {
  const analysis = analyzeFiles([
    {
      path: "app.js",
      content: [
        "function load(input) {",
        "  if (!input) {",
        "    throw new Error('missing');",
        "  }",
        "  return parse(input);",
        "}",
        "",
        "function parse(value) {",
        "  return value.trim();",
        "}",
      ].join("\n"),
    },
  ]);
  const load = analysis.symbols.find((item) => item.name === "load");
  assert.deepEqual(load.source, { path: "app.js", startLine: 1, endLine: 6 });
  assert.ok(load.pseudocode.some((step) => step === "Check whether !input is true"));
  assert.ok(load.pseudocode.some((step) => step.startsWith("Raise an error")));
  assert.ok(!load.pseudocode.some((step) => step === "Perform the operation described by this statement"));
  assert.ok(load.flowNodes.some((node) => node.kind === "branch" && node.source.startLine === 2));
  assert.ok(load.flowNodes.some((node) => node.kind === "exception" && node.source.startLine === 3));
  const call = analysis.relationships.find((item) => item.type === "calls" && item.label === "parse");
  assert.deepEqual(call.source, { path: "app.js", startLine: 5, endLine: 5 });
  assert.equal(getSourceText([{ path: "app.js", content: "one\ntwo\nthree" }], {
    path: "app.js",
    startLine: 2,
    endLine: 3,
  }), "two\nthree");
});

test("summarizes iteration as a language-neutral for-each step", () => {
  const analysis = analyzeFiles([{
    path: "routes.js",
    content: "function register(routes) {\n  for (const route of routes) {\n    save(route);\n  }\n}",
  }]);

  assert.ok(analysis.symbols[0].pseudocode.includes("For each route in routes"));
});

test("extracts Python symbols and excludes generated dependency folders", () => {
  const analysis = analyzeFiles([
    { path: "api/views.py", content: "def lookup(user_id):\n    return user_id\n\ndef home():\n    return lookup(1)\n" },
    { path: "node_modules/pkg/index.js", content: "export function hidden() {}" },
  ]);

  assert.deepEqual(analysis.symbols.map((symbol) => symbol.name), ["lookup", "home"]);
  assert.equal(analysis.symbols[0].source.startLine, 1);
  assert.equal(analysis.symbols[0].source.endLine, 3);
  assert.equal(analysis.repository.fileCount, 1);
});

test("normalizes Windows-style source paths for lookups", () => {
  assert.equal(getSourceText([{ path: "src\\app.js", content: "return 1;" }], {
    path: "src/app.js",
    startLine: 1,
    endLine: 1,
  }), "return 1;");
});
