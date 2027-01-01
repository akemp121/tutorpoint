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
