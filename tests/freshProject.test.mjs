import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'vite';

test('fresh-project transfer keeps its source and protects an unsent blank draft', async () => {
  const server = await createServer({ server: { middlewareMode: true, hmr: false } });
  try {
    const { blankDraftMatches, copyFreshProjectAttachments, hasBlankDraft, openFreshProject } = await server.ssrLoadModule('/src/freshProject.ts');
    const attachment = { id: 'original', width: 20, height: 40, region: null, capturedAt: 5 };
    const source = { id: 'project', draft: 'preserved' };
    const state = { activeProjectId: source.id, projects: [source], blankDraft: '', blankDraftAttachments: [attachment] };
    const prompt = { text: 'Different task', attachments: [attachment] };
    const controller = new AbortController();
    const copies = await copyFreshProjectAttachments(prompt, async id => `${id}-copy`, controller.signal);
    assert.deepEqual(copies, [{ ...attachment, id: 'original-copy' }]);
    assert.equal(prompt.attachments[0], attachment);
    assert.equal(hasBlankDraft(state), true);
    assert.equal(blankDraftMatches({ ...state, blankDraftAttachments: [] }, state), false);
    const opened = openFreshProject(state, state, { text: prompt.text, attachments: copies });
    assert.equal(opened.activeProjectId, null);
    assert.equal(opened.projects[0], source);
    assert.equal(opened.blankDraft, 'Different task');
    const changed = { ...state, blankDraft: 'New edit' };
    assert.throws(() => openFreshProject(changed, state, { text: prompt.text, attachments: copies }), /draft changed/);
    assert.equal(openFreshProject(changed, state).blankDraft, 'New edit');
    controller.abort();
    await assert.rejects(copyFreshProjectAttachments(prompt, async () => { throw Error('unexpected copy'); }, controller.signal), { name: 'AbortError' });
  } finally { await server.close(); }
});
