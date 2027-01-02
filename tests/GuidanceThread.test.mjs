import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

const server = await createServer({ server: { middlewareMode: true }, appType: 'custom' });
const { GuidanceThread, ReturnToStep } = await server.ssrLoadModule('/src/GuidanceThread.tsx');
test.after(() => server.close());

test('follow-ups are retained in an accessible step-labeled disclosure', () => {
  const html = renderToStaticMarkup(React.createElement(GuidanceThread, { stepNumber: 2 }, 'Question and answer'));
  assert.match(html, /<details class="guidance-thread">/);
  assert.match(html, /<summary>Follow-ups for step 2<\/summary>/);
  assert.match(html, /Question and answer/);
  assert.match(renderToStaticMarkup(React.createElement(GuidanceThread, { stepNumber: 1, defaultOpen: true })), /<details[^>]* open=""/);
});

test('return action is a keyboard-accessible button with the associated step', () => {
  let calls = 0;
  const element = ReturnToStep({ stepNumber: 3, onReturn: () => calls++ });
  const html = renderToStaticMarkup(element);
  assert.match(html, /<button type="button"/);
  assert.match(html, /aria-hidden="true">↑<\/span> Return to step 3/);
  element.props.onClick();
  assert.equal(calls, 1);
});
