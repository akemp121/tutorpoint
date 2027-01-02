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

test('diagram events and item closes are guarded by generation and key even during placement', async () => {
  const server = await createServer({ server: { middlewareMode: true, hmr: false } });
  try {
    const { createCalloutController } = await server.ssrLoadModule('/src/visualCallouts.ts');
    const capture = { id: 'fresh', capturedAt: Date.now() };
    const part = { key: 'part-1', label: 'Menu', confidence: .9, rect: { x: 0, y: 0, width: .1, height: .1 } };
    const diagram = { captureId: 'fresh', parts: [part, { ...part, key: 'part-2' }] };
    let finish, started, shownGeneration;
    const showing = new Promise(resolve => { started = resolve; });
    const closes = [];
    const controller = createCalloutController({ show: async () => true, dismiss: async () => {},
      showSet: async (_diagram, generation) => { shownGeneration = generation; started(); await new Promise(resolve => { finish = resolve; }); return true; },
      closeItem: async (...args) => { closes.push(args); } });
    const pending = controller.placeSet(diagram, capture, () => true);
    await showing;
    assert.equal(controller.itemClosed(shownGeneration - 1, 'part-1'), false);
    assert.equal(controller.itemClosed(shownGeneration, 'unknown'), false);
    assert.equal(controller.itemClosed(shownGeneration, 'part-1'), true);
    finish();
    assert.equal(await pending, true);
    await controller.closeItem(shownGeneration, 'part-1');
    await controller.closeItem(shownGeneration, 'part-2');
    assert.deepEqual(closes, [[shownGeneration, 'part-2']]);
    assert.equal(controller.diagramDismissed(shownGeneration - 1), false);
    assert.equal(controller.diagramDismissed(shownGeneration), true);
    await controller.dismiss();
    assert.equal(controller.itemClosed(shownGeneration, 'part-2'), false);
    assert.equal(await controller.placeSet({ ...diagram, parts: [{ ...part, confidence: .5 }] }, capture, () => true), false);
  } finally { await server.close(); }
});
