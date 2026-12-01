import test from "node:test";
import assert from "node:assert/strict";

import {
  ANTHROPIC_SECRET_KEY,
  DEFAULT_ANTHROPIC_MODEL,
  explainSelectedCode,
  hasAnthropicApiKey,
  removeAnthropicApiKey,
  saveAnthropicApiKey,
} from "./anthropicClient.js";

function createSecrets(initialValue) {
  const values = new Map(initialValue ? [[ANTHROPIC_SECRET_KEY, initialValue]] : []);
  return {
    values,
    async get(key) {
      return values.get(key);
    },
    async store(key, value) {
      values.set(key, value);
    },
    async delete(key) {
      values.delete(key);
    },
  };
}

function jsonResponse(payload, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      return payload;
    },
  };
}

test("stores, replaces, checks, and removes the key only through SecretStorage", async () => {
  const secrets = createSecrets();

  assert.equal(await hasAnthropicApiKey(secrets), false);
  await saveAnthropicApiKey(secrets, "  secret-value  ");
  assert.equal(await hasAnthropicApiKey(secrets), true);
  assert.equal(secrets.values.get(ANTHROPIC_SECRET_KEY), "secret-value");
  await saveAnthropicApiKey(secrets, "replacement-value");
  assert.equal(secrets.values.get(ANTHROPIC_SECRET_KEY), "replacement-value");
  await removeAnthropicApiKey(secrets);
  assert.equal(await hasAnthropicApiKey(secrets), false);
});

test("rejects empty or control-character API keys without storing them", async () => {
  const secrets = createSecrets();
  await assert.rejects(saveAnthropicApiKey(secrets, "  "), /non-empty API key/);
  await assert.rejects(saveAnthropicApiKey(secrets, "key\nleak"), /control characters/);
  assert.equal(secrets.values.size, 0);
});

test("requires explicit consent and a saved key before any request", async () => {
  const secrets = createSecrets("private-key");
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return jsonResponse({ content: [{ type: "text", text: "Explanation." }] });
  };

  await assert.rejects(explainSelectedCode({
    secrets, code: "const x = 1;", language: "javascript", consented: false, fetchImpl,
  }), /requires explicit consent/);
  await assert.rejects(explainSelectedCode({
    secrets: createSecrets(), code: "const x = 1;", language: "javascript", consented: true, fetchImpl,
  }), /No Anthropic API key/);
  assert.equal(calls, 0);
});

test("sends only selected source with the configured model after consent", async () => {
  const secrets = createSecrets("private-key");
  let request;
  const result = await explainSelectedCode({
    secrets,
    code: "function selected() { return 1; }",
    language: "javascript",
    model: "claude-test-model",
    consented: true,
    fetchImpl: async (url, options) => {
      request = { url, options };
      return jsonResponse({ content: [
        { type: "text", text: "  It returns one.  " },
        { type: "tool_use", id: "ignored" },
        { type: "text", text: "It has no input." },
      ] });
    },
  });

  assert.equal(request.url, "https://api.anthropic.com/v1/messages");
  assert.equal(request.options.method, "POST");
  assert.equal(request.options.headers["x-api-key"], "private-key");
  assert.equal(request.options.headers["anthropic-version"], "2023-06-01");
  const body = JSON.parse(request.options.body);
  assert.equal(body.model, "claude-test-model");
  assert.equal(body.max_tokens, 1200);
  assert.match(body.messages[0].content, /function selected/);
  assert.doesNotMatch(body.messages[0].content, /src\/private-file\.js|workspace root/);
  assert.equal(result, "It returns one.\n\nIt has no input.");
  assert.equal(DEFAULT_ANTHROPIC_MODEL, "claude-sonnet-4-20250514");
});

test("reports authentication, throttling, and other HTTP errors without echoing response details", async () => {
  const secrets = createSecrets("private-key");
  for (const [status, message] of [
    [401, /rejected the saved API key/],
    [429, /rate limit/],
    [503, /HTTP 503/],
  ]) {
    await assert.rejects(explainSelectedCode({
      secrets,
      code: "const x = 1;",
      language: "javascript",
      consented: true,
      fetchImpl: async () => jsonResponse({ error: { message: "do not surface this detail" } }, status),
    }), (error) => message.test(error.message) && !error.message.includes("do not surface"));
  }
});

test("surfaces malformed, empty, network, cancellation, and oversized-input failures", async () => {
  const secrets = createSecrets("private-key");
  const base = { secrets, code: "const x = 1;", language: "javascript", consented: true };
  await assert.rejects(explainSelectedCode({
    ...base,
    fetchImpl: async () => ({ status: 200, ok: true, async json() { throw new Error("bad json"); } }),
  }), /unreadable response/);
  await assert.rejects(explainSelectedCode({
    ...base,
    fetchImpl: async () => ({}),
  }), /malformed HTTP response/);
  await assert.rejects(explainSelectedCode({
    ...base,
    fetchImpl: async () => jsonResponse({ content: [] }),
  }), /no explanation text/);
  await assert.rejects(explainSelectedCode({
    ...base,
    fetchImpl: async () => { throw new Error("sensitive transport details"); },
  }), (error) => /network connection/.test(error.message) && !error.message.includes("sensitive"));
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(explainSelectedCode({
    ...base,
    signal: controller.signal,
    fetchImpl: async () => { const error = new Error("cancelled"); error.name = "AbortError"; throw error; },
  }), /cancelled/);
  await assert.rejects(explainSelectedCode({
    ...base,
    signal: controller.signal,
    fetchImpl: async () => ({
      status: 200,
      ok: true,
      async json() { const error = new Error("cancelled"); error.name = "AbortError"; throw error; },
    }),
  }), /cancelled/);
  await assert.rejects(explainSelectedCode({
    ...base,
    code: "x".repeat(25_001),
    fetchImpl: async () => { throw new Error("must not call fetch"); },
  }), /character limit/);
});
