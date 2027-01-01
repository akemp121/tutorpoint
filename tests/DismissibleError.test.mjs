import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const read = path => readFile(new URL(path, import.meta.url), "utf8");

test("dismissible errors expose an accessible button and configurable role and class", async () => {
  const [source, css] = await Promise.all([read("../src/DismissibleError.tsx"), read("../src/DismissibleError.css")]);
  assert.match(source, /role = "alert"/);
  assert.match(source, /role=\{role\}/);
  assert.match(source, /\["dismissible-error", className\]/);
  assert.match(source, /<span>\{message\}<\/span>/);
  assert.match(source, /type="button"[^>]*aria-label="Dismiss error"[^>]*onClick=\{onDismiss\}/);
  assert.match(css, /\.dismissible-error__close:focus-visible/);
});

test("OpenAI settings dismisses only its current error", async () => {
  const source = await read("../src/OpenAiSettings.tsx");
  assert.match(source, /\{error && <DismissibleError message=\{error\} onDismiss=\{\(\) => setError\(""\)\} \/>\}/);
});
