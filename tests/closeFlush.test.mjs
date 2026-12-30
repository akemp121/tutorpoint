import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "vite";

test("normal close waits for the latest queued snapshot and ignores duplicate close requests", async () => {
  const server = await createServer({ server: { middlewareMode: true, hmr: false } });
  try {
    const { createCloseFlush } = await server.ssrLoadModule('/src/closeFlush.ts');
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const events = [];
    const flush = createCloseFlush(async value => { if (value === 'first') await gate; events.push(value); }, () => events.push('error'), () => {});
    flush.update('first'); flush.update('latest');
    const closing = flush.close(async () => events.push('destroy'));
    await flush.close(async () => events.push('duplicate'));
    flush.update('ignored');
    assert.deepEqual(events, []);
    release(); await closing;
    assert.deepEqual(events, ['first', 'latest', 'destroy']);
  } finally { await server.close(); }
});

test("failed save keeps the window open and a later close retries the retained snapshot", async () => {
  const server = await createServer({ server: { middlewareMode: true, hmr: false } });
  try {
    const { createCloseFlush } = await server.ssrLoadModule('/src/closeFlush.ts');
    let fail = true, destroyed = 0, errors = 0;
    const saved = [];
    const flush = createCloseFlush(async value => { if (fail) throw Error('disk full'); saved.push(value); }, () => errors++, () => {});
    flush.update('draft');
    await flush.close(async () => destroyed++);
    assert.equal(destroyed, 0); assert.equal(flush.isClosing(), false); assert.ok(errors);
    fail = false;
    await flush.close(async () => destroyed++);
    assert.deepEqual(saved, ['draft']); assert.equal(destroyed, 1);
  } finally { await server.close(); }
});
