import assert from "node:assert/strict";
import test from "node:test";
test("native Acrylic is the only configured window material", async () => {
  const { readFile } = await import("node:fs/promises");
  const config = JSON.parse(await readFile(new URL("../src-tauri/tauri.conf.json", import.meta.url), "utf8"));
  const app = await readFile(new URL("../src/main.tsx", import.meta.url), "utf8");
  assert.deepEqual(config.app.windows[0].windowEffects.effects, ["acrylic"]);
  assert.equal(config.app.windows[0].transparent, true);
  assert.match(app, /<main className="glass"(?:\s[^>]*)?>/);
  assert.doesNotMatch(app, /glass-switcher|setEffects|clearEffects/);
});

test("glass styles provide theme and accessibility fallbacks", async () => {
  const { readFile } = await import("node:fs/promises");
  const css = await readFile(new URL("../src/style.css", import.meta.url), "utf8");
  assert.match(css, /@media \(prefers-color-scheme: light\)/);
  assert.match(css, /@media \(prefers-reduced-transparency: reduce\)[\s\S]*?background: var\(--solid-surface\)/);
  assert.match(css, /@media \(forced-colors: active\)[\s\S]*?background: Canvas; color: CanvasText/);
  assert.match(css, /@media \(prefers-reduced-transparency: reduce\)[\s\S]*?\.prompt \{ background: var\(--solid-surface\)/);
  assert.match(css, /@media \(forced-colors: active\)[\s\S]*?\.prompt \{ border: 1px solid CanvasText; background: Canvas/);
  assert.doesNotMatch(css, /backdrop-filter/);
});

test("native surfaces expose the backdrop while keeping prompt text legible at extreme backgrounds", async () => {
  const { readFile } = await import("node:fs/promises");
  const css = await readFile(new URL("../src/style.css", import.meta.url), "utf8");
  const dark = css.match(/^:root \{([^}]*)\}/m)?.[1];
  const light = css.match(/@media \(prefers-color-scheme: light\)\s*\{\s*:root \{([^}]*)\}/)?.[1];
  assert.ok(dark && light);
  assert.match(css, /\.glass \{[^}]*background: linear-gradient\(145deg, rgba\(255,255,255,\.04\), transparent 45%\), var\(--surface\)/);
  assert.doesNotMatch(css, /text-shadow/);
  for (const [theme, backdrop, highlight] of [[dark, 255, .04], [light, 0, 0]]) {
    const surface = theme.match(/--surface: rgba\((\d+),\1,\1,([.\d]+)\)/);
    const secondary = theme.match(/--secondary: #([\da-f]{2})\1\1/i);
    const prompt = theme.match(/--prompt: rgba\((\d+),\1,\1,([.\d]+)\)/);
    assert.ok(surface && secondary && prompt);
    const alpha = Number(surface[2]);
    assert.ok(alpha >= .3 && alpha <= .4, "native surface should remain noticeably translucent");
    assert.ok(Number(prompt[2]) >= .65 && Number(prompt[2]) <= .75, "prompt should remain visibly translucent while supporting contrast");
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
