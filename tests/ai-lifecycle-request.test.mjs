import assert from "node:assert/strict";
import { before, after, test } from "node:test";
import { createServer } from "vite";

let server, project, conversation, storeModule;
before(async () => {
  server = await createServer({ server: { middlewareMode: true, hmr: false } });
  [project, conversation, storeModule] = await Promise.all([
    server.ssrLoadModule("/src/aiProject.ts"),
    server.ssrLoadModule("/src/aiConversation.ts"),
    server.ssrLoadModule("/src/projectStore.ts"),
  ]);
});
after(async () => { await server?.close(); });

const screenshot = (id, region = null) => ({ id, capturedAt: 1, width: 100, height: 80, region });
const prompt = (text, attachments = []) => ({ text, attachments, submittedAt: "2025-01-01T00:00:00.000Z" });
const blank = () => ({ projects: [], activeProjectId: null, blankDraft: "first", blankDraftAttachments: [] });

test("first response promotes a pending project without stealing background selection", () => {
  let state = project.beginTurn(blank(), null, "one", prompt(" first "));
  assert.equal(state.activeProjectId, "one");
  assert.equal(state.blankDraft, "");
  assert.equal(state.pendingFirst[0].status, "pending");
  assert.equal(project.updateTurn(state, "one", ""), state);
  state = { ...state, activeProjectId: null, blankDraft: "another draft" };
  state = project.updateTurn(state, "one", "partial");
  assert.equal(state.activeProjectId, null);
  assert.equal(state.blankDraft, "another draft");
  assert.deepEqual(state.pendingFirst, []);
  assert.equal(state.projects[0].name, "first");
  assert.deepEqual(state.projects[0].prompts[0].response, { status: "streaming", text: "partial" });
});

test("a first-turn checkpoint is promoted once; its failed draft attachment can be removed", async () => {
  const captured = screenshot("first-check");
  const later = { ...screenshot("later-selection"), capturedAt: 2 };
  const request = { ...prompt("How do I do this?", [captured, later]), screenCheckCaptureId: captured.id };
  const pending = project.beginTurn(blank(), null, "one", request);
  const started = project.updateTurn(pending, "one", "", undefined, true).projects[0];
  assert.deepEqual(started.screenChecks, [captured]);
  assert.equal(started.latestScreenCaptureId, later.id);
  assert.deepEqual(project.recordTurnEvidence(started, request).screenChecks, [captured]);
  const interrupted = project.updateTurn(pending, "one", "", { error: "stopped" });
  const edited = project.setComposer(interrupted, "one", p => ({ ...p, attachments: [later] }));
  assert.equal(edited.pendingFirst[0].prompt.screenCheckCaptureId, undefined);
  await storeModule.createProjectStore({ getItem: () => null, setItem() {} }).save(edited);
});

test("hidden tutoring output creates a new tutoring project without exposing a partial plan", () => {
  const initial = project.beginTurn(blank(), null, "one", prompt("task"));
  const started = project.updateTurn(initial, "one", "", undefined, true);
  assert.deepEqual(started.projects[0].tutoring, { plans: [], activePlan: null });
  assert.equal(started.projects[0].prompts[0].response.text, "");
  const answer = { text: "Overview", citations: [], context: [], tutoring: {
    kind: "plan", mode: "new", overview: "Overview", steps: ["First", "Second"],
  } };
  const completed = project.updateTurn(started, "one", answer.text, { answer, model: "test" });
  assert.equal(completed.projects[0].tutoring.plans[0].groups[0].promptIndex, 0);
  const pendingQuestion = project.beginTurn(completed, "one", "one", prompt("why?"));
  const interrupted = project.updateTurn(pendingQuestion, "one", "Because", { error: "Stopped" });
  assert.deepEqual(interrupted.projects[0].tutoring, completed.projects[0].tutoring);
  assert.equal(interrupted.projects[0].draft, "why?");
  assert.deepEqual(interrupted.projects[0].prompts[1].response, { status: "interrupted", text: "Because", error: "Stopped" });
});

test("legacy projects remain conversation-only after another completed response", () => {
  const initial = { ...blank(), projects: [{ id: "legacy", name: "Legacy", prompts: [prompt("old")], draft: "new" }] };
  const started = project.beginTurn(initial, "legacy", "legacy", prompt("new"));
  const answer = { text: "Answer", citations: [], context: [] };
  const completed = project.updateTurn(started, "legacy", answer.text, { answer, model: "test" });
  assert.equal(completed.projects[0].tutoring, undefined);
  assert.equal(completed.projects[0].prompts[1].response.text, "Answer");
});

test("failed first request is editable and interrupted streaming restores its prompt and attachments", () => {
  const image = screenshot("image");
  let state = project.beginTurn(blank(), null, "one", prompt("question", [image]));
  state = project.updateTurn(state, "one", "", { error: "Response stopped." });
  assert.equal(state.pendingFirst[0].status, "failed");
  state = project.setComposer(state, "one", p => ({ ...p, text: "retry" }));
  assert.equal(state.pendingFirst[0].prompt.text, "retry");
  state = project.beginTurn(state, "one", "one", state.pendingFirst[0].prompt);
  state = project.updateTurn(state, "one", "partial");
  state = project.updateTurn(state, "one", "partial", { error: "network failure" });
  const saved = state.projects[0];
  assert.deepEqual(saved.prompts[0].response, { status: "interrupted", text: "partial", error: "network failure" });
  assert.equal(saved.draft, "retry");
  assert.deepEqual(saved.draftAttachments, [image]);
  state = project.setComposer(state, "one", p => ({ ...p, text: "edited" }));
  assert.equal(state.projects[0].draft, "edited");
});

test("restart recovery preserves partial text and restores draft, including pending requests", async () => {
  const image = screenshot("capture");
  let state = project.beginTurn(blank(), null, "one", prompt("question", [image]));
  state = project.updateTurn(state, "one", "unfinished");
  state = { ...state, pendingFirst: [{ id: "two", status: "pending", prompt: prompt("other") }] };
  let raw = null;
  const storage = { getItem: () => raw, setItem: (_key, value) => { raw = value; } };
  await storeModule.createProjectStore(storage).save(state);
  const loaded = await storeModule.createProjectStore(storage).load();
  const recovered = storeModule.recoverInterrupted(loaded);
  assert.equal(recovered.projects[0].prompts[0].response.status, "interrupted");
  assert.equal(recovered.projects[0].prompts[0].response.text, "unfinished");
  assert.equal(recovered.projects[0].draft, "question");
  assert.deepEqual(recovered.projects[0].draftAttachments, [image]);
  assert.equal(recovered.pendingFirst[0].status, "failed");
  assert.equal(recovered.pendingFirst[0].prompt.text, "other");
  assert.equal(storeModule.recoverInterrupted(recovered), recovered);
});

test("context uses the last completed snapshot and fallback excludes interrupted turns", () => {
  const complete = { ...prompt("old"), response: { status: "complete", text: "answer" } };
  const interrupted = { ...prompt("unfinished"), response: { status: "interrupted", text: "partial" } };
  const snapshot = [{ type: "compaction", encrypted_content: "opaque" }];
  const p = { id: "one", name: "one", draft: "unfinished", prompts: [complete, interrupted], context: { model: "model-a", items: snapshot, inputTokens: 42 } };
  assert.deepEqual(project.contextFor(p, "model-a"), p.context);
  assert.deepEqual(project.contextFor(p, "model-b"), p.context);
  const withoutSnapshot = { ...p, context: undefined };
  assert.deepEqual(project.contextFor(withoutSnapshot, "model-b").items, [conversation.makeUserItem("old", []), { role: "assistant", content: "answer" }]);
});

test("answer retains only latest compacted context and filters unsafe citation URLs", () => {
  const prior = [{ role: "user", content: "old" }];
  const compaction = { type: "compaction", encrypted_content: "opaque" };
  const message = { type: "message", content: [
    { type: "output_text", text: "😀", annotations: [] },
    { type: "output_text", text: "source", annotations: [
      { type: "url_citation", url: "https://example.com/docs", title: "Docs", start_index: 0, end_index: 6 },
      { type: "url_citation", url: "javascript:alert(1)" },
      { type: "url_citation", url: "https://user:pass@example.com/" },
      { type: "url_citation", url: "not a url" },
    ] },
  ] };
  const answer = conversation.readAnswer({ output: [{ type: "compaction", encrypted_content: "older" }, compaction, message], usage: { input_tokens: 12 } }, prior);
  assert.equal(answer.text, "😀source");
  assert.deepEqual(answer.context, [compaction, message]);
  assert.deepEqual(answer.citations, [{ url: "https://example.com/docs", title: "Docs", startIndex: 1, endIndex: 7 }]);
  assert.equal(answer.inputTokens, 12);
  assert.equal(conversation.safeCitationUrl("http://example.com"), "http://example.com/");
});

test("full image references retain manual order and become request image fields", () => {
  const images = [screenshot("second", { x: 1, y: 2, width: 10, height: 20 }), screenshot("first")];
  const item = conversation.makeUserItem("explain", images);
  assert.deepEqual(item.content, [
    { type: "input_text", text: "explain" },
    { type: "input_text", text: "Screenshot 1 (captureId: second): full enabled desktop; the outlined area marks my focus." },
    { type: "input_image", captureId: "second", detail: "high" },
    { type: "input_text", text: "Screenshot 2 (captureId: first): full enabled desktop." },
    { type: "input_image", captureId: "first", detail: "high" },
  ]);
  assert.deepEqual([...conversation.usedCaptureIds([item])], ["second", "first"]);
  assert.throws(() => conversation.materialize([item], new Map()), /unavailable/);
  const input = conversation.materialize([item], new Map([["first", "data:first"], ["second", "data:second"]]));
  assert.deepEqual(input[0].content.filter(part => part.type === "input_image"), [
    { type: "input_image", image_url: "data:second", detail: "high" },
    { type: "input_image", image_url: "data:first", detail: "high" },
  ]);
  const payload = conversation.streamPayload({ model: "model", effort: "high", webSearch: true }, input);
  assert.equal(payload.model, "model");
  assert.deepEqual(payload.input, input);
  assert.deepEqual(payload.reasoning, { effort: "high" });
  assert.equal(payload.store, false);
  assert.deepEqual(payload.tools, [{ type: "web_search" }]);
  assert.equal(payload.max_tool_calls, 4);
  assert.deepEqual(payload.include, ["reasoning.encrypted_content"]);
  assert.deepEqual(payload.context_management, [{ type: "compaction", compact_threshold: conversation.compactThreshold }]);
  conversation.validateImageBudget(input);
});
