import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "vite";

test("checkpoint selection, persistence, recovery and isolation", async () => {
  const server = await createServer({ server: { middlewareMode: true, hmr: false } });
  try {
    const { createProjectStore, recordScreenCheck, selectSubmittedScreenCapture, latestScreenCapture, recoverInterrupted } = await server.ssrLoadModule("/src/projectStore.ts");
    let value = null;
    let fail = false;
    const storage = { getItem: () => value, setItem: (_key, next) => { if (fail) throw Error("disk full"); value = next; } };
    const store = createProjectStore(storage);
    const image = (id, capturedAt) => ({ id, capturedAt, width: 10, height: 10, region: null });
    const prompt = { text: "hello", submittedAt: new Date(0).toISOString() };
    const project = { id: "p", name: "P", draft: "", prompts: [prompt] };
    const other = { id: "q", name: "Q", draft: "", prompts: [prompt] };
    let state = { projects: [project, other], activeProjectId: "p", blankDraft: "" };
    await store.save(state); // Legacy data has no checkpoint metadata.
    assert.equal(latestScreenCapture((await store.load()).projects[0]), undefined);
    recordScreenCheck(project, image("check", 5));
    const submitted = { ...prompt, attachments: [image("newest", 8), image("older", 6), image("tie", 8)] };
    project.prompts.push(submitted);
    selectSubmittedScreenCapture(project, submitted);
    assert.equal(latestScreenCapture(project).id, "newest");
    assert.equal(project.screenChecks[0].id, "check");
    assert.equal(submitted.attachments.length, 3);
    project.pendingPostDoneCheck = true;
    await store.save(state);
    state = await createProjectStore(storage).load();
    assert.equal(latestScreenCapture(state.projects[0]).id, "newest");
    assert.equal(latestScreenCapture(state.projects[1]), undefined);
    state = recoverInterrupted(state);
    assert.equal(state.projects[0].pendingPostDoneCheck, false);
    assert.equal(state.projects[0].postDoneCheckInterrupted, true);
    const draftImage = image("draft", 10);
    const synthetic = { ...state, projects: [{ ...state.projects[0], draft: "keep my draft", draftAttachments: [draftImage], prompts: [...state.projects[0].prompts, { ...prompt, screenCheck: true, response: { status: "streaming", text: "partial" } }] }, state.projects[1]] };
    const recovered = recoverInterrupted(synthetic).projects[0];
    assert.equal(recovered.draft, "keep my draft");
    assert.deepEqual(recovered.draftAttachments, [draftImage]);
    assert.equal(recovered.prompts.at(-1).response.status, "interrupted");
    await store.save(state);
    assert.equal((await store.load()).projects[0].postDoneCheckInterrupted, true);
    recordScreenCheck(state.projects[0], image("later-check", 9));
    fail = true;
    await assert.rejects(store.save(state), /disk full/);
    assert.equal(latestScreenCapture((await store.load()).projects[0]).id, "newest");
    fail = false;
    state.projects[0].latestScreenCaptureId = "missing";
    await assert.rejects(store.save(state), /Invalid project data/);
    await store.deleteProject("p");
    assert.deepEqual((await store.load()).projects.map(p => p.id), ["q"]);
  } finally { await server.close(); }
});
