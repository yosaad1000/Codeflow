export const ANTHROPIC_SECRET_KEY = "codeflow.anthropic.apiKey";
export const DEFAULT_ANTHROPIC_MODEL = "claude-sonnet-4-20250514";
export const MAX_EXPLANATION_CHARS = 25_000;

export async function saveAnthropicApiKey(secrets, value) {
  const key = value.trim();
  if (!key || /[\u0000-\u001f\u007f]/.test(key)) {
    throw new Error("Enter a non-empty API key without control characters.");
  }
  await secrets.store(ANTHROPIC_SECRET_KEY, key);
}

export async function removeAnthropicApiKey(secrets) {
  await secrets.delete(ANTHROPIC_SECRET_KEY);
}

export async function hasAnthropicApiKey(secrets) {
  return Boolean(await secrets.get(ANTHROPIC_SECRET_KEY));
}

export async function explainSelectedCode({
  secrets,
  code,
  language,
  model = DEFAULT_ANTHROPIC_MODEL,
  consented,
  fetchImpl = globalThis.fetch,
  signal,
}) {
  if (consented !== true) throw new Error("Anthropic analysis requires explicit consent for this request.");
  if (typeof code !== "string" || !code.trim()) throw new Error("Select non-empty code to explain.");
  if (code.length > MAX_EXPLANATION_CHARS) {
    throw new Error(`Selected code exceeds the ${MAX_EXPLANATION_CHARS.toLocaleString()} character limit.`);
  }
  if (typeof fetchImpl !== "function") throw new Error("This VS Code runtime does not provide an HTTP client.");
  const apiKey = await secrets.get(ANTHROPIC_SECRET_KEY);
  if (!apiKey) throw new Error("No Anthropic API key is saved. Run “Codeflow: Set Anthropic API Key” first.");
  if (typeof model !== "string" || !model.trim()) throw new Error("Configure a non-empty Anthropic model name.");

  let response;
  try {
    response = await fetchImpl("https://api.anthropic.com/v1/messages", {
      method: "POST",
      signal,
      headers: {
        "content-type": "application/json",
        "anthropic-version": "2023-06-01",
        "x-api-key": apiKey,
      },
      body: JSON.stringify({
        model: model.trim(),
        max_tokens: 1200,
        messages: [{
          role: "user",
          content: `Explain this selected ${language || "source"} code in clear language. Describe its purpose, key steps, inputs and outputs, and notable edge cases. Do not assume context that is not present.\n\n\`\`\`${language || ""}\n${code}\n\`\`\``,
        }],
      }),
    });
  } catch (error) {
    if (signal?.aborted || error?.name === "AbortError") {
      throw new Error("Anthropic explanation was cancelled.");
    }
    throw new Error("Could not connect to Anthropic. Check your network connection and try again.");
  }

  if (!response || typeof response.json !== "function" || !Number.isInteger(response.status) || typeof response.ok !== "boolean") {
    throw new Error("Anthropic returned a malformed HTTP response.");
  }

  let payload;
  try {
    payload = await response.json();
  } catch (error) {
    if (signal?.aborted || error?.name === "AbortError") {
      throw new Error("Anthropic explanation was cancelled.");
    }
    throw new Error(`Anthropic returned an unreadable response (HTTP ${response.status}).`);
  }
  if (!response.ok) {
    if (response.status === 401) throw new Error("Anthropic rejected the saved API key. Replace it and try again.");
    if (response.status === 429) throw new Error("Anthropic rate limit reached. Wait a moment and try again.");
    throw new Error(`Anthropic request failed (HTTP ${response.status}).`);
  }
  const explanation = Array.isArray(payload?.content)
    ? payload.content.filter((block) => block?.type === "text" && typeof block.text === "string")
      .map((block) => block.text.trim()).filter(Boolean).join("\n\n")
    : "";
  if (!explanation) throw new Error("Anthropic returned no explanation text.");
  return explanation;
}
