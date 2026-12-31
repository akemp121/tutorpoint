import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "vite";

test("capture settings default on and retain disconnected disabled monitor IDs", async () => {
  const server = await createServer({ server: { middlewareMode: true, hmr: false } });
  const original = globalThis.localStorage;
  const values = new Map();
  globalThis.localStorage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
  try {
    const { loadCaptureSettings, saveCaptureSettings } = await server.ssrLoadModule("/src/capture.ts");
    assert.deepEqual(loadCaptureSettings(), { disabledMonitorIds: [], automaticCapture: true, visualCallouts: true });
    const settings = { disabledMonitorIds: ["disconnected-monitor"], automaticCapture: false, visualCallouts: false };
    saveCaptureSettings(settings);
    assert.deepEqual(loadCaptureSettings(), settings);
    values.set("tutorpoint.capture.settings.v1", "bad json");
    assert.equal(loadCaptureSettings().automaticCapture, true);
  } finally { globalThis.localStorage = original; await server.close(); }
});

test("transactional saves preserve state on failure and permit removing an unsaved attachment", async () => {
  const server = await createServer({ server: { middlewareMode: true, hmr: false } });
  try {
    const { createCloseFlush } = await server.ssrLoadModule("/src/closeFlush.ts");
    let fail = true;
    const saved = [];
    const flush = createCloseFlush(async value => { if (fail) throw new Error("disk full"); saved.push(value); }, () => {}, () => {});
    flush.update({ attachments: ["unsaved"] });
    assert.equal(await flush.settled(), false);
    assert.equal(await flush.commit({ attachments: [] }), false);
    fail = false;
    assert.equal(await flush.commit({ attachments: [] }, true), true);
    assert.deepEqual(saved, [{ attachments: [] }]);
    assert.equal(await flush.settled(), true);
  } finally { await server.close(); }
});

test("blank attachments transfer on initial submission and project drafts stay isolated", async () => {
  const server = await createServer({ server: { middlewareMode: true, hmr: false } });
  const originalCrypto = globalThis.crypto;
  if (!originalCrypto) globalThis.crypto = (await import("node:crypto")).webcrypto;
  try {
    const { createProjectStore } = await server.ssrLoadModule("/src/projectStore.ts");
    let value = null;
    const store = createProjectStore({ getItem: () => value, setItem: (_key, next) => { value = next; } });
    const image = { id: "one", width: 10, height: 10, region: null, capturedAt: 1 };
    const initial = await store.load();
    await store.save({ ...initial, blankDraft: "hello", blankDraftAttachments: [image] });
    let state = await store.createProject("hello");
    assert.deepEqual(state.projects[0].prompts[0].attachments, [image]);
    assert.deepEqual(state.blankDraftAttachments, []);
    state.projects[0].draftAttachments = [image];
    await store.save(state);
    await store.openBlank();
    state = await store.load();
    assert.deepEqual(state.blankDraftAttachments, []);
    assert.deepEqual(state.projects[0].draftAttachments, [image]);
    const checkpoint = { ...image, id: "check", capturedAt: 2 };
    state.projects[0].screenChecks = [checkpoint];
    await store.save(state);
    assert.deepEqual((await store.load()).projects[0].screenChecks, [checkpoint]);
    state.blankDraftAttachments = [{ ...image, region: { x: 8, y: 0, width: 3, height: 4 } }];
    await assert.rejects(store.save(state), /Invalid project data/);
    assert.deepEqual((await store.load()).blankDraftAttachments, []);
  } finally { if (!originalCrypto) delete globalThis.crypto; await server.close(); }
});
