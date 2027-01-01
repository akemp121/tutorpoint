import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "vite";

test("OpenAI preferences default, round-trip, validate and never persist extra fields", async () => {
  const server = await createServer({ server: { middlewareMode: true, hmr: false } });
  const previous = globalThis.localStorage;
  let stored = null;
  globalThis.localStorage = { getItem: () => stored, setItem: (_, value) => { stored = value; } };
  try {
    const { loadAiOptions, saveAiOptions } = await server.ssrLoadModule("/src/openAiPreferences.ts");
    const defaults = { model: "gpt-6-luna", effort: "high", webSearch: true };
    assert.deepEqual(loadAiOptions(), defaults);
    const options = { model: "gpt-6.2-sol", effort: "low", webSearch: false, key: "secret" };
    saveAiOptions(options);
    assert.deepEqual(loadAiOptions(), { model: options.model, effort: options.effort, webSearch: false });
    assert.ok(!stored.includes("secret"));
    stored = '{"model":"invalid","effort":"medium","webSearch":"false"}';
    assert.deepEqual(loadAiOptions(), { ...defaults, effort: "medium" });
    stored = "not json";
    assert.deepEqual(loadAiOptions(), defaults);
  } finally {
    if (previous === undefined) delete globalThis.localStorage; else globalThis.localStorage = previous;
    await server.close();
  }
});
