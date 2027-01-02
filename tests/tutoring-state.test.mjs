import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'vite';

test('durable tutoring progress, navigation and safe classification corrections', async () => {
  const server = await createServer({ server: { middlewareMode: true, hmr: false } });
  try {
    const { emptyTutoring, applyTutoring, navigateTutoring, completeTutoringStep, tutoringSteps, validTutoring } = await server.ssrLoadModule('/src/tutoring.ts');
    const plan = (mode, overview, steps) => ({ kind: 'plan', mode, overview, steps });
    let state = applyTutoring(emptyTutoring(), plan('new', 'First', ['one', 'two']), 0);
    assert.throws(() => applyTutoring(state, plan('new', 'Pivot', ['x']), 1));
    assert.deepEqual(state.plans[0].groups[0].steps, ['one', 'two']);
    state = completeTutoringStep(state);
    state = navigateTutoring(state, -1);
    assert.throws(() => completeTutoringStep(state));
    state = navigateTutoring(state, 1);
    state = completeTutoringStep(state);
    state = navigateTutoring(state, -1);
    assert.equal(state.plans[0].completed, 2);
    state = applyTutoring(state, plan('new', 'Second', ['three', 'four']), 1);
    state = completeTutoringStep(state);
    state = applyTutoring(state, { kind: 'correct', mode: 'append' }, 2);
    assert.deepEqual(tutoringSteps(state.plans[0]), ['one', 'two', 'three', 'four']);
    assert.equal(state.plans[0].completed, 3);
    assert.equal(state.plans[0].viewed, 3);
    state = applyTutoring(state, { kind: 'correct', mode: 'new' }, 3);
    assert.equal(state.plans[0].completed, 2);
    assert.equal(state.plans[1].completed, 1);
    assert.equal(state.plans[1].viewed, 1);
    assert.ok(validTutoring(JSON.parse(JSON.stringify(state)), 4));
    assert.equal(validTutoring(state, 1), false);
    const before = JSON.stringify(state);
    assert.throws(() => applyTutoring(state, plan('append', 'bad', ['']), 4));
    assert.equal(JSON.stringify(state), before);
    const unfinished = applyTutoring(emptyTutoring(), plan('new', 'A', ['a', 'b']), 0);
    assert.throws(() => applyTutoring(unfinished, plan('append', 'B', ['c']), 1), /active/);
    let oneStep = completeTutoringStep(applyTutoring(emptyTutoring(), plan('new', 'A', ['a']), 0));
    assert.equal(oneStep.plans[0].viewed, 1, 'completion is a separate view');
    oneStep = navigateTutoring(oneStep, -1);
    assert.equal(oneStep.plans[0].viewed, 0);
    assert.equal(oneStep.plans[0].completed, 1, 'review does not reopen the plan');
    oneStep = navigateTutoring(oneStep, 1);
    assert.equal(oneStep.plans[0].viewed, 1);
  } finally { await server.close(); }
});

test('project store round trips tutoring and rejects invalid links without overwriting', async () => {
  const server = await createServer({ server: { middlewareMode: true, hmr: false } });
  try {
    const { createProjectStore } = await server.ssrLoadModule('/src/projectStore.ts');
    const { emptyTutoring, applyTutoring } = await server.ssrLoadModule('/src/tutoring.ts');
    let raw = null;
    const store = createProjectStore({ getItem: () => raw, setItem: (_key, value) => { raw = value; } });
    const state = { projects: [{ id: 'p', name: 'P', draft: '', prompts: [{ text: 'x', submittedAt: new Date().toISOString() }] }], activeProjectId: 'p', blankDraft: '' };
    await store.save(state);
    assert.equal((await store.load()).projects[0].tutoring, undefined);
    state.projects[0].tutoring = applyTutoring(emptyTutoring(), { kind: 'plan', mode: 'new', overview: 'O', steps: ['S'] }, 0);
    await store.save(state);
    assert.deepEqual((await store.load()).projects[0].tutoring, state.projects[0].tutoring);
    const saved = raw;
    state.projects[0].tutoring.plans[0].groups[0].promptIndex = 1;
    await assert.rejects(store.save(state));
    assert.equal(raw, saved);
  } finally { await server.close(); }
});

test('revisions preserve completed progress and archive only presented superseded guidance', async () => {
  const server = await createServer({ server: { middlewareMode: true, hmr: false } });
  try {
    const { emptyTutoring, applyTutoring, completeTutoringStep, navigateTutoring, reviseTutoring, tutoringSteps, validTutoring } = await server.ssrLoadModule('/src/tutoring.ts');
    const original = applyTutoring(emptyTutoring(), { kind: 'plan', mode: 'new', overview: 'Original', steps: ['one', 'two', 'three'] }, 0);
    const completed = completeTutoringStep(original);
    const pending = reviseTutoring(completed, { overview: 'Adjusted', steps: ['new two', 'new three'] }, 1, false);
    assert.deepEqual(tutoringSteps(pending.plans[0]), ['one', 'new two', 'new three']);
    assert.equal(pending.plans[0].completed, 1);
    assert.equal(pending.plans[0].viewed, 1);
    assert.deepEqual(pending.plans[0].revisions, []);
    assert.throws(() => applyTutoring(pending, { kind: 'correct', mode: 'new' }, 2), /reclassify/);
    assert.deepEqual(tutoringSteps(completed.plans[0]), ['one', 'two', 'three']);
    const reviewing = navigateTutoring(completed, -1);
    const revised = reviseTutoring(reviewing, { overview: 'Adjusted', steps: ['fix'] }, 1, true);
    assert.deepEqual(revised.plans[0].revisions, [{ promptIndex: 0, overview: 'Original', steps: ['two'], stepIds: ['step:0:1'] }]);
    assert.equal(revised.plans[0].viewed, 0);
    const again = reviseTutoring(revised, { overview: 'Again', steps: ['different'] }, 2, true);
    assert.deepEqual(again.plans[0].revisions.map(group => group.steps), [['two'], ['fix']]);
    assert.ok(validTutoring(JSON.parse(JSON.stringify(again)), 3));
    assert.equal(validTutoring(again, 2), false);
    assert.throws(() => reviseTutoring(again, { overview: 'bad', steps: [''] }, 3, true));
    assert.throws(() => reviseTutoring(again, { overview: 'bad', steps: ['x'] }, 2, true));
    assert.throws(() => applyTutoring(again, { kind: 'correct', mode: 'new' }, 3), /reclassify/);
    const finished = completeTutoringStep(completeTutoringStep(completeTutoringStep(original)));
    assert.throws(() => reviseTutoring(finished, { overview: 'x', steps: ['x'] }, 3, false));
    const first = reviseTutoring(original, { overview: 'Replacement', steps: ['x'] }, 1, true);
    assert.equal(first.plans[0].overview, 'Replacement');
    assert.ok(validTutoring(first, 2));
  } finally { await server.close(); }
});

test('stable identities resolve completed and superseded guidance across revisions and corrections', async () => {
  const server = await createServer({ server: { middlewareMode: true, hmr: false } });
  try {
    const { emptyTutoring, applyTutoring, completeTutoringStep, reviseTutoring, viewedTutoringStep, resolveTutoringStep, validTutoring } = await server.ssrLoadModule('/src/tutoring.ts');
    let state = applyTutoring(emptyTutoring(), { kind: 'plan', mode: 'new', overview: 'Plan', steps: ['one', 'two', 'three'] }, 0);
    const first = viewedTutoringStep(state).id;
    state = completeTutoringStep(state);
    const second = viewedTutoringStep(state).id;
    state = reviseTutoring(state, { overview: 'Revised', steps: ['replacement'] }, 1, true);
    state = JSON.parse(JSON.stringify(state));
    assert.equal(resolveTutoringStep(state, first).instruction, 'one');
    assert.deepEqual([resolveTutoringStep(state, second).instruction, resolveTutoringStep(state, second).number, resolveTutoringStep(state, second).superseded], ['two', 2, true]);
    assert.notEqual(viewedTutoringStep(state).id, second);
    assert.ok(validTutoring(state, 2));
    state.plans[0].groups[1].stepIds = [first];
    assert.equal(validTutoring(state, 2), false);
  } finally { await server.close(); }
});

test('interrupted follow-up retains its step identity for retry and restart', async () => {
  const server = await createServer({ server: { middlewareMode: true, hmr: false } });
  try {
    const { beginTurn, updateTurn } = await server.ssrLoadModule('/src/aiProject.ts');
    const { recoverInterrupted } = await server.ssrLoadModule('/src/projectStore.ts');
    let state = { projects: [{ id: 'p', name: 'P', draft: '', prompts: [{ text: 'start', submittedAt: '2025-01-01T00:00:00Z' }] }], activeProjectId: 'p', blankDraft: '' };
    const prompt = { text: 'why?', submittedAt: '2025-01-01T00:00:00Z', stepId: 'step:0:0' };
    state = beginTurn(state, 'p', 'p', prompt);
    const recovered = recoverInterrupted(JSON.parse(JSON.stringify(state)));
    assert.equal(recovered.projects[0].draftStepId, prompt.stepId);
    state = updateTurn(state, 'p', '', { error: 'failed' });
    assert.equal(state.projects[0].draftStepId, prompt.stepId);
    state = beginTurn(state, 'p', 'p', { text: 'why again?', submittedAt: prompt.submittedAt });
    assert.equal(state.projects[0].prompts.at(-1).stepId, prompt.stepId);
    assert.equal(state.projects[0].draftStepId, undefined);
  } finally { await server.close(); }
});
