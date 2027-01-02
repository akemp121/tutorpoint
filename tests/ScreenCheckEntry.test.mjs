import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

const server = await createServer({ server: { middlewareMode: true }, appType: 'custom' });
const { ScreenCheckEntry } = await server.ssrLoadModule('/src/ScreenCheckEntry.tsx');
test.after(() => server.close());

test('screen checks display their actual status and supplied thumbnail without prompt text', () => {
  for (const [status, label] of [['pending', 'Screenshot saved · Checking…'], ['saved', 'Analysis complete'], ['failed', 'Screenshot saved · Analysis did not complete']]) {
    const html = renderToStaticMarkup(React.createElement(ScreenCheckEntry, { status, thumbnail: React.createElement('img', { src: '/capture.png', alt: 'Captured desktop' }) }));
    assert.match(html, /aria-label="Screen check"/);
    assert.match(html, new RegExp(label));
    assert.match(html, /alt="Captured desktop"/);
    assert.doesNotMatch(html, /user message|synthetic prompt/i);
  }
  const capturing = renderToStaticMarkup(React.createElement(ScreenCheckEntry, { status: 'pending' }));
  assert.match(capturing, /Capturing…/);
  assert.doesNotMatch(capturing, /Screenshot saved|Analysis complete/);
});
