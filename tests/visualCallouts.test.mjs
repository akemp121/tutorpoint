import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'vite';

test('callouts require recent matching evidence and cannot survive a later dismissal', async () => {
  const server = await createServer({ server: { middlewareMode: true, hmr: false } });
  try {
    const { calloutIsEligible, createCalloutController } = await server.ssrLoadModule('/src/visualCallouts.ts');
    const now = Date.now();
    const capture = { id: 'fresh', capturedAt: now, width: 100, height: 100, region: null };
    const callout = { captureId: 'fresh', rect: { x: .2, y: .2, width: .1, height: .1 }, label: 'Export', confidence: .95 };
    assert.equal(calloutIsEligible(callout, capture, now), true);
    assert.equal(calloutIsEligible(callout, undefined, now), false);
    assert.equal(calloutIsEligible(callout, { ...capture, id: 'other' }, now), false);
    assert.equal(calloutIsEligible(callout, capture, now + 100_000), false);
    assert.equal(calloutIsEligible({ ...callout, confidence: .5 }, capture, now), false);
    let finishShow, started;
    const showing = new Promise(resolve => { started = resolve; });
    let visible = false;
    const controller = createCalloutController({
      show: async () => { started(); await new Promise(resolve => { finishShow = resolve; }); visible = true; return true; },
      dismiss: async () => { visible = false; },
    });
    const pending = controller.place(callout, capture, () => true);
    await showing;
    const dismissed = controller.dismiss();
    finishShow();
    assert.equal(await pending, false);
    await dismissed;
    assert.equal(visible, false);
    assert.equal(await controller.place(callout, capture, () => false), false);
  } finally { await server.close(); }
});
