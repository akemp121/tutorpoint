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
