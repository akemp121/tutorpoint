import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

const server = await createServer({ server: { middlewareMode: true }, appType: 'custom' });
const { TutoringGuidance, HistoricalTutoringPlan, SupersededTutoringGuidance } = await server.ssrLoadModule('/src/TutoringGuidance.tsx');
test.after(() => server.close());
const steps = [{ text: '**First**' }, { text: 'Second' }, { text: 'Secret future' }];
const render = props => renderToStaticMarkup(React.createElement(TutoringGuidance, { steps, viewedIndex: 0, presentedCount: 1, completed: false, onViewStep() {}, onDone() {}, ...props }));

test('shows only the current step and accessible navigation boundaries', () => {
  const html = render({});
  assert.match(html, /Step 1 of 3/);
  assert.match(html, /<strong>First<\/strong>/);
  assert.doesNotMatch(html, /Second|Secret future/);
  assert.match(html, /aria-label="Previous step" disabled/);
  assert.match(html, /aria-label="Next presented step" disabled/);
  assert.doesNotMatch(html, /class="tutoring-done" disabled/);
});

test('earlier steps and busy guidance cannot be marked done; completion survives review', () => {
  const earlier = render({ presentedCount: 2 });
  assert.match(earlier, /class="tutoring-done" disabled/);
  assert.doesNotMatch(earlier, /aria-label="Next presented step" disabled/);
  assert.match(render({ doneDisabled: true }), /class="tutoring-done" disabled/);
  const completed = render({ completed: true, presentedCount: 2 });
  assert.match(completed, /✓.*Task completed/);
  assert.match(completed, /class="tutoring-done" disabled/);
  assert.equal(render({ viewedIndex: 2, presentedCount: 2 }), '');
});

test('completion can be reviewed even for a one-step plan', () => {
  const props = { steps: [{ text: 'Only instruction' }], presentedCount: 1, completed: true };
  const completed = render({ ...props, viewedIndex: 1 });
  assert.match(completed, /Task completed/);
  assert.doesNotMatch(completed, /Only instruction|tutoring-done/);
  assert.doesNotMatch(completed, /aria-label="Previous step" disabled/);
  const review = render({ ...props, viewedIndex: 0 });
  assert.match(review, /Task completed/);
  assert.match(review, /Only instruction/);
  assert.match(review, /aria-label="Return to completion"/);
});

test('superseded guidance is expandable read-only review, not actionable guidance', () => {
  const html = renderToStaticMarkup(React.createElement(SupersededTutoringGuidance, { overview: 'Old **overview**', steps: steps.slice(0, 2) }));
  assert.match(html, /<details class="tutoring-history">/);
  assert.match(html, /<summary>Superseded guidance<\/summary>/);
  assert.match(html, /Old <strong>overview<\/strong>/);
  assert.match(html, /Previous step 1/);
  assert.match(html, /First/);
  assert.match(html, /Second/);
  assert.doesNotMatch(html, /<button|Done|Current guidance|Secret future/);
});

test('historical plans include overview and presented steps but never future instructions', () => {
  const html = renderToStaticMarkup(React.createElement(HistoricalTutoringPlan, { overview: 'An **overview**', steps, presentedCount: 2, completed: true }));
  assert.match(html, /<details/);
  assert.match(html, /<strong>overview<\/strong>/);
  assert.match(html, /First/);
  assert.match(html, /Second/);
  assert.doesNotMatch(html, /Secret future/);
  assert.match(html, /✓ Completed/);
});
