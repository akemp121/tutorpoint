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
    assert.deepEqual(revised.plans[0].revisions, [{ promptIndex: 0, overview: 'Original', steps: ['two'] }]);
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
