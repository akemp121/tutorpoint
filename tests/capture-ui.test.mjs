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
  assert.match(css, /\.submitted-captures button \{[^}]*width: 42px; height: 31px/);
  assert.match(css, /\.draft-capture > button:first-child \{ height: 42px; border-radius: 6px/);
  assert.match(css, /\.remove-capture \{[^}]*right: 0; top: 0; transform: translate\(50%, -50%\)/);
  assert.match(app, /className="round-icon remove-capture"[^\n]+><CloseIcon \/><\/button>/);
});

test("viewer supports keyboard dismissal and restores the invoking thumbnail", async () => {
  const [app, css] = await Promise.all([read("../src/main.tsx"), read("../src/style.css")]);
  assert.match(app, /event\.key === "Escape".*closeViewer\(\)/);
  assert.match(app, /viewerTrigger\.current\?\.focus\(\)/);
  assert.match(app, /aria-label="Close screenshot viewer"[^>]*><CloseIcon \/>/);
  assert.doesNotMatch(app, /Images do not restore or control/);
  assert.match(css, /\.glass:has\(\.capture-viewer\) \.remove-capture \{ visibility: hidden; \}/);
  assert.match(css, /max-height: calc\(100vh - 68px\); object-fit: contain/);
});

test("pinned chrome and inner scroll panes remain separated; Send and Back share icon styling", async () => {
  const [app, css] = await Promise.all([read("../src/main.tsx"), read("../src/style.css")]);
  assert.match(app, /project-heading[\s\S]*?<h1>Settings<\/h1>[\s\S]*?className="settings-content"/);
  assert.match(css, /\.settings-content \{[^}]*min-height: 0; overflow-y: auto/);
  assert.match(css, /\.project-items \{[^}]*overflow-y: auto/);
  assert.match(css, /\.conversation \{[^}]*overflow-y: auto/);
  assert.match(css, /html, body, #root \{ overflow: hidden/);
  assert.match(app, /className="round-icon action-icon send"[^\n]*Stop response[^\n]*<StopIcon \/> : <ArrowIcon \/>/);
  assert.equal([...app.matchAll(/className="round-icon action-icon" aria-label="Back"[^\n]+><ArrowIcon direction="left" \/><\/button>/g)].length, 2);
  assert.match(css, /\.round-icon \{ display: grid; place-items: center/);
  assert.match(css, /\.project-heading > \.action-icon \{[^}]*width: 28px; height: 28px/);
  assert.match(app, /event\.key === "Enter" && !event\.shiftKey/);
});
