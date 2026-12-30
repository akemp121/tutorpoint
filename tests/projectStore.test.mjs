import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import test from "node:test";
import { createServer } from "vite";

test("project storage persists isolated drafts, active project and deletion", async () => {
  const server = await createServer({ server: { middlewareMode: true, hmr: false } });
  const originalCrypto = globalThis.crypto;
  if (!originalCrypto) globalThis.crypto = webcrypto;
  try {
    const { createProjectStore } = await server.ssrLoadModule("/src/projectStore.ts");
    const data = new Map();
    const storage = { getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) };
    const store = createProjectStore(storage);
    assert.deepEqual(await store.load(), { projects: [], activeProjectId: null, blankDraft: "" });
    await store.saveBlankDraft("first prompt");
    let state = await store.createProject("first prompt");
    const first = state.activeProjectId;
    assert.equal(state.blankDraft, "");
    assert.equal(state.projects[0].name, "Project 1");
    await Promise.all([store.saveProjectDraft(first, "draft one"), store.openBlank(), store.saveBlankDraft("blank")]);
    state = await store.createProject("second prompt");
    const second = state.activeProjectId;
    await store.saveProjectDraft(second, "draft two");
    await store.saveBlankDraft("preserved blank");
    await store.selectProject(first);
    await store.renameProject(first, "  renamed  ");
    await store.renameProject(first, "  ");
    state = await createProjectStore(storage).load();
    assert.equal(state.activeProjectId, first);
    assert.deepEqual(state.projects.map(({ name, draft }) => [name, draft]), [["renamed", "draft one"], ["Project 2", "draft two"]]);
    state = await store.deleteProject(first);
    assert.equal(state.activeProjectId, null);
    assert.equal(state.blankDraft, "preserved blank");
    state = await store.createProject("third prompt");
    assert.equal(state.projects[1].name, "Project 1");
    assert.equal(state.projects[0].prompts[0].text, "second prompt");
  } finally {
    if (!originalCrypto) delete globalThis.crypto;
    await server.close();
  }
});

test("read and write failures reject without overwriting unreadable data", async () => {
  const server = await createServer({ server: { middlewareMode: true, hmr: false } });
  try {
    const { createProjectStore } = await server.ssrLoadModule("/src/projectStore.ts");
    let value = "not json";
    let writes = 0;
    const storage = { getItem: () => value, setItem: () => { writes++; throw new Error("disk full"); } };
    const store = createProjectStore(storage);
    await assert.rejects(store.load());
    await assert.rejects(store.saveBlankDraft("x"));
    assert.equal(writes, 0);
    assert.equal(value, "not json");
    value = null;
    await assert.rejects(store.saveBlankDraft("x"), /disk full/);
    assert.equal(writes, 1);
    assert.equal((await store.load()).blankDraft, "");
  } finally { await server.close(); }
});
