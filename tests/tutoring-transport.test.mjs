import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'vite';

const tick = () => new Promise(resolve => setTimeout(resolve, 0));

test('tutoring transport repairs malformed guidance once, preserves sources, and stops during repair', async () => {
  const callbacks = new Map(), starts = [], cancellations = [];
  let next = 0, listener;
  globalThis.window = {
    addEventListener() {},
    __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener(_event, id) { callbacks.delete(id); } },
    __TAURI_INTERNALS__: {
      transformCallback(fn) { const id = ++next; callbacks.set(id, fn); return id; },
      async invoke(cmd, args) {
        if (cmd === 'plugin:event|listen') { listener = args.handler; return listener; }
        if (cmd === 'plugin:event|unlisten') return;
        if (cmd === 'openai_start') { starts.push(args); return; }
        if (cmd === 'openai_cancel') { cancellations.push(args.requestId); return; }
        throw Error(cmd);
      },
    },
  };
  const server = await createServer({ server: { middlewareMode: true, hmr: false } });
  try {
    const { streamTutoringAnswer, makeUserItem } = await server.ssrLoadModule('/src/aiConversation.ts');
    const options = { model: 'gpt-6-luna', effort: 'low', webSearch: true };
    const user = makeUserItem('Help me configure the app', []);
    const emit = (index, type, data = null) => callbacks.get(listener)({ payload: { requestId: starts[index].requestId, type, data } });
    const complete = (index, text, annotations = []) => {
      emit(index, 'event', { type: 'response.output_text.delta', delta: text });
      emit(index, 'event', { type: 'response.completed', response: { output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text, annotations }] }] } });
    };
    const start = (controller, updates) => streamTutoringAnswer(options, [], user, new Map(), undefined,
      { signal: controller.signal, onUpdate: update => updates.push(update) }, 'Experience: beginner');
    const malformed = 'TUTORING_DIRECTIVE {"kind":"plan"';
    const valid = 'TUTORING_DIRECTIVE {"kind":"plan","mode":"new","overview":"Set it up.","steps":["Open settings."]}';

    const updates = [], first = start(new AbortController(), updates);
    await tick();
    assert.equal(starts.length, 1);
    complete(0, malformed);
    await tick();
    assert.equal(starts.length, 2, 'malformed plan starts exactly one repair');
    assert.ok(updates.some(update => update.preparing));
    assert.ok(starts[1].body.input.some(item => item.content?.some(part => part.text === malformed)), 'repair receives malformed response');
    complete(1, valid, [{ type: 'url_citation', url: 'https://example.com/docs', title: 'Docs', start_index: 0, end_index: 10 }]);
    const answer = await first;
    assert.equal(answer.text, 'Set it up.');
    assert.deepEqual(answer.tutoring, { kind: 'plan', mode: 'new', overview: 'Set it up.', steps: ['Open settings.'] });
    assert.deepEqual(answer.citations, [{ url: 'https://example.com/docs', title: 'Docs' }]);
    assert.ok(updates.every(update => !('text' in update)), 'structured stream is never exposed');
    assert.equal(starts.length, 2);

    const failedUpdates = [], failed = start(new AbortController(), failedUpdates);
    const failedCheck = assert.rejects(failed, /could not prepare valid guidance/i);
    await tick(); complete(2, malformed); await tick();
    assert.equal(starts.length, 4);
    complete(3, malformed);
    await failedCheck; await tick();
    assert.equal(starts.length, 4, 'invalid repair is terminal');
    assert.ok(failedUpdates.every(update => !('text' in update)));

    const controller = new AbortController(), stoppedUpdates = [], stopped = start(controller, stoppedUpdates);
    const stoppedCheck = assert.rejects(stopped, /Response stopped/i);
    await tick(); complete(4, malformed); await tick();
    assert.equal(starts.length, 6);
    controller.abort();
    await stoppedCheck; await tick();
    assert.ok(cancellations.includes(starts[5].requestId));
    assert.equal(starts.length, 6, 'stopping repair does not retry');
    assert.ok(stoppedUpdates.every(update => !('text' in update)));
  } finally { await server.close(); delete globalThis.window; }
});
