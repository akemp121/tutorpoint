import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "vite";

test("glass options clear the previous native effect and apply the selected material", async () => {
  const server = await createServer({ server: { middlewareMode: true, hmr: false } });
  try {
    const { applyGlassStyle, glassOptions } = await server.ssrLoadModule("/src/glass.ts");
    assert.deepEqual(glassOptions.map(option => option.value), ["acrylic", "layered", "mica"]);
    const calls = [];
    const window = {
      async clearEffects() { calls.push("clear"); },
      async setEffects(config) { calls.push(config.effects[0]); },
    };
    for (const style of ["mica", "layered", "acrylic"]) await applyGlassStyle(window, style);
    assert.deepEqual(calls, ["clear", "mica", "clear", "clear", "acrylic"]);
    await assert.rejects(applyGlassStyle({ ...window, async clearEffects() { throw Error("failed"); } }, "mica"));
    await assert.rejects(applyGlassStyle({ ...window, async setEffects() { throw Error("failed"); } }, "acrylic"));
  } finally {
    await server.close();
  }
});
