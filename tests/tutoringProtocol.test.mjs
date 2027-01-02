import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'vite';

test('tutoring framing validates plans and corrections while retaining Markdown', async () => {
  const server = await createServer({ server: { middlewareMode: true, hmr: false } });
  try {
    const { parseTutoring } = await server.ssrLoadModule('/src/tutoringProtocol.ts');
    assert.deepEqual(parseTutoring('What app are you using?'), { text: 'What app are you using?' });
    assert.deepEqual(parseTutoring('TUTORING_DIRECTIVE {"kind":"plan","mode":"new","overview":"Start","steps":["Open it"]}').tutoring, { kind: 'plan', mode: 'new', overview: 'Start', steps: ['Open it'] });
    assert.deepEqual(parseTutoring('TUTORING_DIRECTIVE {"kind":"correct","mode":"append"}').tutoring, { kind: 'correct', mode: 'append' });
    for (const text of ['TUTORING_DIRECTIVE {', 'TUTORING_DIRECTIVE {"kind":"plan","mode":"new","overview":"x","steps":[]}', '```json\n{"kind":"plan"}\n```']) assert.throws(() => parseTutoring(text), /Malformed/);
  } finally { await server.close(); }
});

test('screen-grounded replies and safe revisions validate callouts separately', async () => {
  const server = await createServer({ server: { middlewareMode: true, hmr: false } });
  try {
    const { parseTutoring, readableTutoringPartial } = await server.ssrLoadModule('/src/tutoringProtocol.ts');
    const parse = value => parseTutoring(`TUTORING_DIRECTIVE ${JSON.stringify(value)}`);
    const callout = { captureId: 'capture-1', label: 'Settings', confidence: 0.9, rect: { x: 0.1, y: 0.2, width: 0.3, height: 0.4 } };
    assert.deepEqual(parse({ kind: 'answer', text: ' The settings panel is visible. ', callout }), { text: 'The settings panel is visible.', callout });
    assert.deepEqual(parse({ kind: 'revise', explanation: 'Change course.', steps: ['Try this.'], callout }).tutoring, { kind: 'revise', explanation: 'Change course.', steps: ['Try this.'] });
    assert.deepEqual(parse({ kind: 'pivot', explanation: 'New task.', overview: 'Start.', steps: ['Open it.'] }).tutoring, { kind: 'pivot', explanation: 'New task.', overview: 'Start.', steps: ['Open it.'] });
    for (const rect of [{ x: -0.1, y: 0, width: 0.2, height: 0.2 }, { x: 0.9, y: 0, width: 0.2, height: 0.2 }, { x: 0, y: 0, width: 0, height: 1 }]) {
      assert.equal(parse({ kind: 'answer', text: 'Visible.', callout: { ...callout, rect } }).callout, undefined);
    }
    assert.equal(parse({ kind: 'answer', text: 'Visible.', callout: { ...callout, confidence: 2 } }).callout, undefined);
    assert.throws(() => parse({ kind: 'revise', explanation: 'Change', steps: [] }), /Malformed/);
    assert.throws(() => parse({ kind: 'pivot', explanation: 'Change', steps: ['Do it'] }), /Malformed/);
    assert.equal(readableTutoringPartial('TUTORING_DIRECTIVE {"kind":"revise"'), '');
  } finally { await server.close(); }
});

test('diagrams are bounded and sanitized without losing guidance text', async () => {
  const server = await createServer({ server: { middlewareMode: true, hmr: false } });
  try {
    const { parseTutoring } = await server.ssrLoadModule('/src/tutoringProtocol.ts');
    const part = { label: '  Menu\n item  ', confidence: .9, rect: { x: 0, y: 0, width: .1, height: .2 } };
    const parse = diagram => parseTutoring(`TUTORING_DIRECTIVE ${JSON.stringify({ kind: 'answer', text: 'Keep this text.', diagram })}`);
    const result = parse({ captureId: 'fresh', parts: [part, { ...part, label: 'a'.repeat(100) }] });
    assert.equal(result.text, 'Keep this text.');
    assert.equal(result.diagram.parts[0].label, 'Menu item');
    assert.equal(result.diagram.parts[1].label.length, 80);
    assert.deepEqual(result.diagram.parts.map(p => p.key), ['part-1', 'part-2']);
    for (const parts of [[], Array(9).fill(part), [{ ...part, confidence: 2 }], [{ ...part, label: '\u0000' }]]) {
      assert.deepEqual(parse({ captureId: 'fresh', parts }), { text: 'Keep this text.' });
    }
  } finally { await server.close(); }
});
