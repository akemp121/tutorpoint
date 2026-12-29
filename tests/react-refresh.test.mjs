import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "vite";

test("React Refresh checks the browser window, not the Tauri window", async () => {
  const server = await createServer({ server: { middlewareMode: true } });
  try {
    const result = await server.transformRequest("/src/main.tsx");
    assert.ok(result);
    assert.match(result.code, /const appWindow = getCurrentWindow\(\)/);
    assert.doesNotMatch(result.code, /\b(?:const|let|var) window\s*=/);
    assert.match(result.code, /if \(!window\.\$RefreshReg\$\)/);
  } finally {
    await server.close();
  }
});
