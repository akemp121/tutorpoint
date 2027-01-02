import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'vite';

test('guidance threads partition indexed turns by durable step and effective view', async () => {
  const server = await createServer({ server: { middlewareMode: true, hmr: false } });
  try {
    const { guidanceThreads, selectedGuidanceStep } = await server.ssrLoadModule('/src/guidanceThreads.ts');
    const { emptyTutoring, applyTutoring, completeTutoringStep, reviseTutoring } = await server.ssrLoadModule('/src/tutoring.ts');
    let state = applyTutoring(emptyTutoring(), { kind: 'plan', mode: 'new', overview: 'First', steps: ['one', 'two'] }, 0);
    state = completeTutoringStep(state);
    state = reviseTutoring(state, { overview: 'Revised', steps: ['replacement'] }, 4, true);
    const prompts = [{}, { stepId: 'step:0:0' }, { stepId: 'missing' }, { stepId: 'step:0:1' }, {}, { stepId: 'step:4:0' }, { stepId: 'step:0:1' }];
    const before = JSON.stringify({ state, prompts });
    const result = guidanceThreads(state, 0, prompts);
    assert.equal(result.selectedStep.id, 'step:0:0');
    assert.deepEqual(result.selectedTurns.map(x => x.index), [1]);
    assert.deepEqual(result.mainTurns.map(x => x.index), [0, 1, 2, 4]);
    assert.deepEqual(result.otherThreads.map(x => [x.step.id, x.turns.map(t => t.index)]), [['step:0:1', [3, 6]], ['step:4:0', [5]]]);
    assert.equal(result.otherThreads[0].step.superseded, true);
    assert.equal(result.otherThreads[0].step.planIndex, 0);
    assert.equal(result.otherThreads[0].step.number, 2);
    assert.equal(selectedGuidanceStep(state, 1).id, 'step:4:0');
    assert.equal(selectedGuidanceStep(state, 2), undefined);
    assert.equal(selectedGuidanceStep(state, -1), undefined);
    const completion = guidanceThreads(state, 2, prompts);
    assert.deepEqual(completion.mainTurns.map(x => x.index), [0, 2, 4]);
    assert.deepEqual([...completion.mainTurns, ...completion.otherThreads.flatMap(x => x.turns)].map(x => x.index).sort((a, b) => a - b), prompts.map((_, i) => i));
    assert.equal(JSON.stringify({ state, prompts }), before);
  } finally { await server.close(); }
});

test('historical plan steps retain destination identity', async () => {
  const server = await createServer({ server: { middlewareMode: true, hmr: false } });
  try {
    const { guidanceThreads } = await server.ssrLoadModule('/src/guidanceThreads.ts');
    const { emptyTutoring, applyTutoring, completeTutoringStep } = await server.ssrLoadModule('/src/tutoring.ts');
    let state = applyTutoring(emptyTutoring(), { kind: 'plan', mode: 'new', overview: 'Old', steps: ['old'] }, 0);
    state = completeTutoringStep(state);
    state = applyTutoring(state, { kind: 'plan', mode: 'new', overview: 'New', steps: ['new'] }, 2);
    const result = guidanceThreads(state, 0, [{ stepId: 'step:0:0' }, { stepId: 'step:2:0' }]);
    assert.equal(result.otherThreads[0].step.planIndex, 0);
    assert.equal(result.otherThreads[0].step.id, 'step:0:0');
    assert.deepEqual(result.mainTurns.map(x => x.index), [1]);
    assert.deepEqual(guidanceThreads(emptyTutoring(), 0, [{}, { stepId: 'unknown' }]).mainTurns.map(x => x.index), [0, 1]);
  } finally { await server.close(); }
});
