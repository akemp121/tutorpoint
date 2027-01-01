import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const read = path => readFile(new URL(path, import.meta.url), "utf8");

test("draft thumbnails hide the boundary and expose removal for keyboard and touch", async () => {
  const [app, image, css] = await Promise.all([read("../src/main.tsx"), read("../src/CaptureImages.tsx"), read("../src/style.css")]);
  assert.match(app, /showBoundary=\{false\}/);
  assert.match(image, /showBoundary && region &&/);
  assert.match(app, /aria-label=\{`Remove screenshot \$\{index \+ 1\}`\}/);
  assert.match(css, /\.draft-capture:focus-within \.remove-capture/);
  assert.match(css, /@media \(hover: none\) \{ \.remove-capture \{ opacity: 1;/);
  assert.match(css, /width: 62px; height: 62px; border-radius: 6px/);
});

test("viewer supports keyboard dismissal and restores the invoking thumbnail", async () => {
  const [app, css] = await Promise.all([read("../src/main.tsx"), read("../src/style.css")]);
  assert.match(app, /event\.key === "Escape".*closeViewer\(\)/);
  assert.match(app, /viewerTrigger\.current\?\.focus\(\)/);
  assert.match(app, /aria-label="Close screenshot viewer"/);
  assert.doesNotMatch(app, /Images do not restore or control/);
  assert.match(css, /max-height: calc\(100vh - 68px\); object-fit: contain/);
});

test("pinned chrome and inner scroll panes remain separated, and send uses an SVG", async () => {
  const [app, css] = await Promise.all([read("../src/main.tsx"), read("../src/style.css")]);
  assert.match(app, /project-heading[\s\S]*?<h1>Settings<\/h1>[\s\S]*?className="settings-content"/);
  assert.match(css, /\.settings-content \{[^}]*min-height: 0; overflow-y: auto/);
  assert.match(css, /\.project-items \{[^}]*overflow-y: auto/);
  assert.match(css, /\.conversation \{[^}]*overflow-y: auto/);
  assert.match(css, /html, body, #root \{ overflow: hidden/);
  assert.match(app, /className="send"[^>]*><svg/);
  assert.match(app, /event\.key === "Enter" && !event\.shiftKey/);
});
