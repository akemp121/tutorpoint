import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

const server = await createServer({ server: { middlewareMode: true }, appType: 'custom' });
const { FreshProjectSuggestion } = await server.ssrLoadModule('/src/FreshProjectSuggestion.tsx');
test.after(() => server.close());

function buttons(node) {
  if (!React.isValidElement(node)) return [];
  return [...(node.type === 'button' ? [node] : []), ...React.Children.toArray(node.props.children).flatMap(buttons)];
}

test('offers an accessible suggestion and copies the request when no blank draft exists', () => {
  const decisions = [];
  const props = { reason: 'This is a different task.', hasBlankDraft: false, onDecision: decision => decisions.push(decision) };
  const html = renderToStaticMarkup(React.createElement(FreshProjectSuggestion, props));
  assert.match(html, /aria-label="New project suggestion"/);
  assert.match(html, /This is a different task\./);
  assert.match(html, /editable new-project draft/);
  assert.match(html, /attachments/);
  assert.doesNotMatch(html, /Keep existing|Replace New Project draft/);
  const actions = buttons(FreshProjectSuggestion(props));
  assert.equal(actions.length, 2);
  actions.forEach(action => { assert.equal(action.props.type, 'button'); action.props.onClick(); });
  assert.deepEqual(decisions, ['stay', 'transfer']);
});

test('explicitly offers to replace or keep an existing blank draft', () => {
  const decisions = [];
  const props = { reason: '<new task>', hasBlankDraft: true, onDecision: decision => decisions.push(decision) };
  const html = renderToStaticMarkup(React.createElement(FreshProjectSuggestion, props));
  assert.match(html, /&lt;new task&gt;/);
  assert.match(html, /already contains unsent work/);
  assert.match(html, /Replace New Project draft with this request/);
  assert.match(html, /Keep existing New Project draft/);
  const actions = buttons(FreshProjectSuggestion(props));
  assert.equal(actions.length, 3);
  actions.forEach(action => action.props.onClick());
  assert.deepEqual(decisions, ['stay', 'transfer', 'keep-blank']);
});
