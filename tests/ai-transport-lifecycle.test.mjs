import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "vite";

const tick = () => new Promise(resolve => setTimeout(resolve, 0));
test("shared transport callback survives completion, errors, stops and concurrent title requests", async () => {
  const callbacks = new Map(), starts = [], cancellations = [];
  let next = 0, listener, unload;
  globalThis.window = {
    addEventListener(name, fn) { if (name === "pagehide") unload = fn; },
    __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener(_event, id) { callbacks.delete(id); } },
    __TAURI_INTERNALS__: {
      transformCallback(fn) { const id = ++next; callbacks.set(id, fn); return id; },
      async invoke(cmd, args) {
        if (cmd === "plugin:event|listen") { listener = args.handler; return listener; }
        if (cmd === "plugin:event|unlisten") return;
        if (cmd === "openai_start") { starts.push(args); return; }
        if (cmd === "openai_cancel") { cancellations.push(args.requestId); return; }
        throw Error(cmd);
      },
    },
  };
  const server = await createServer({ server: { middlewareMode: true, hmr: false } });
  try {
    const { generateTitle } = await server.ssrLoadModule('/src/aiConversation.ts');
    const options = { model: 'gpt-6-luna', effort: 'low', webSearch: false };
    const first = generateTitle(options, 'first', new AbortController().signal);
    const controller = new AbortController();
    const stopped = generateTitle(options, 'second', controller.signal);
    const stoppedCheck = assert.rejects(stopped, /Response stopped/);
    await tick();
    assert.equal(starts.length, 2);
    const emit = (requestId, type, data = null) => callbacks.get(listener)({ payload: { requestId, type, data } });
    emit(starts[0].requestId, 'event', { type: 'response.completed', response: { output: [{ type: 'message', content: [{ type: 'output_text', text: 'Title' }] }] } });
    assert.equal(await first, 'Title');
    emit(starts[0].requestId, 'done');
    controller.abort();
    await stoppedCheck;
    emit(starts[1].requestId, 'cancelled');
    assert.deepEqual(cancellations, [starts[1].requestId]);
    const failed = generateTitle(options, 'third', new AbortController().signal);
    const failedCheck = assert.rejects(failed, /failure/);
    await tick();
    emit(starts[2].requestId, 'error', { message: 'failure' });
    await failedCheck;
    assert.equal(callbacks.size, 1);
    const last = generateTitle(options, 'closing', new AbortController().signal);
    const closedCheck = assert.rejects(last, /Response stopped/);
    await tick();
    unload();
    await closedCheck;
    await tick();
    assert.ok(cancellations.includes(starts[3].requestId));
    assert.equal(callbacks.size, 0);
  } finally { await server.close(); delete globalThis.window; }
});
