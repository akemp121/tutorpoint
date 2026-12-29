import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "vite";

test("header dragging starts only for primary clicks outside controls", async () => {
  const server = await createServer({ server: { middlewareMode: true, hmr: false } });
  const originalElement = globalThis.Element;
  class Element {
    constructor(inButton = false) { this.inButton = inButton; }
    closest(selector) { assert.equal(selector, "button"); return this.inButton ? this : null; }
  }
  globalThis.Element = Element;
  try {
    const { startHeaderDrag } = await server.ssrLoadModule("/src/header-drag.ts");
    let drags = 0;
    const drag = () => { drags++; };
    for (const target of [new Element(), new Element(), new Element()]) {
      startHeaderDrag({ button: 0, target }, drag);
    }
    startHeaderDrag({ button: 0, target: new Element(true) }, drag);
    startHeaderDrag({ button: 2, target: new Element() }, drag);
    startHeaderDrag({ button: 0, target: null }, drag);
    assert.equal(drags, 3);
  } finally {
    if (originalElement === undefined) delete globalThis.Element;
    else globalThis.Element = originalElement;
    await server.close();
  }
});
