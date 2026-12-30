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

test("initial selected glass matches the native startup effect", async () => {
  const { readFile } = await import("node:fs/promises");
  const config = JSON.parse(await readFile(new URL("../src-tauri/tauri.conf.json", import.meta.url), "utf8"));
  const app = await readFile(new URL("../src/main.tsx", import.meta.url), "utf8");
  assert.deepEqual(config.app.windows[0].windowEffects.effects, ["acrylic"]);
  assert.match(app, /useState<GlassStyle>\("acrylic"\)/);
  assert.equal(config.app.windows[0].transparent, true);
});

test("glass styles provide theme and accessibility fallbacks", async () => {
  const { readFile } = await import("node:fs/promises");
  const css = await readFile(new URL("../src/style.css", import.meta.url), "utf8");
  assert.match(css, /@media \(prefers-color-scheme: light\)/);
  assert.match(css, /@media \(prefers-reduced-transparency: reduce\)[\s\S]*?background: var\(--solid-surface\)/);
  assert.match(css, /@media \(forced-colors: active\)[\s\S]*?background: Canvas; color: CanvasText/);
  assert.doesNotMatch(css, /backdrop-filter/);
});

test("native surfaces expose the backdrop while keeping secondary text legible at extreme backgrounds", async () => {
  const { readFile } = await import("node:fs/promises");
  const css = await readFile(new URL("../src/style.css", import.meta.url), "utf8");
  const dark = css.match(/^:root \{([^}]*)\}/m)?.[1];
  const light = css.match(/@media \(prefers-color-scheme: light\)\s*\{\s*:root \{([^}]*)\}/)?.[1];
  assert.ok(dark && light);
  assert.match(css, /\.glass \{[^}]*background: linear-gradient\(145deg, rgba\(255,255,255,\.04\), transparent 45%\), var\(--surface\)/);
  assert.match(css, /header, h1, \.glass-switcher label, \.glass-error, \.guidance, \.footer \{ text-shadow: var\(--text-shadow\)/);
  for (const [theme, backdrop, highlight] of [[dark, 255, .04], [light, 0, 0]]) {
    const surface = theme.match(/--surface: rgba\((\d+),\1,\1,([.\d]+)\)/);
    const secondary = theme.match(/--secondary: #([\da-f]{2})\1\1/i);
    const prompt = theme.match(/--prompt: rgba\((\d+),\1,\1,([.\d]+)\)/);
    assert.ok(surface && secondary && prompt);
    const alpha = Number(surface[2]);
    assert.ok(alpha >= .3 && alpha <= .4, "native surface should remain noticeably translucent");
    assert.ok(Number(prompt[2]) >= .8, "prompt must provide a targeted readable surface");
    const blend = (front, a, back) => front * a + back * (1 - a);
    const background = blend(Number(prompt[1]), Number(prompt[2]), blend(255, highlight, blend(Number(surface[1]), alpha, backdrop)));
    const luminance = value => {
      const channel = value / 255;
      return channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4;
    };
    const values = [luminance(background), luminance(parseInt(secondary[1], 16))].sort((a, b) => b - a);
    assert.ok((values[0] + .05) / (values[1] + .05) >= 4.5, "secondary text contrast on prompt");
  }
});
