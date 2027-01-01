import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

const server = await createServer({ server: { middlewareMode: true }, appType: 'custom' });
const { AssistantMarkdown } = await server.ssrLoadModule('/src/AssistantMarkdown.tsx');
const render = (text, citations) => renderToStaticMarkup(React.createElement(AssistantMarkdown, { text, citations }));
test.after(() => server.close());

test('renders formatting and incomplete streaming snapshots', () => {
  const html = render('# Heading\n\n**bold** and `code`\n\n- item\n\n> quote\n\n| A | B |\n| - | - |\n| x | y |\n\n```js\nx()\n```');
  for (const tag of ['<h1>', '<strong>', '<code>', '<ul>', '<blockquote>', '<table>', '<pre tabindex="0" aria-label="Code block">']) assert.ok(html.includes(tag), tag);
  for (const snapshot of ['Hello **', 'Hello **world', 'Hello **world**', '```js\nconst x =']) assert.ok(render(snapshot).includes('Hello') || render(snapshot).includes('const x'));
});

test('places Unicode and overlapping citations without changing Markdown syntax, falling back for unsafe positions', () => {
  const citations = [
    { url: 'https://example.com/1', title: 'one', startIndex: 0, endIndex: 2 },
    { url: 'https://example.com/2', title: 'two', startIndex: 1, endIndex: 2 },
    { url: 'https://example.com/3', title: 'three', startIndex: 4, endIndex: 8 },
    { url: 'https://example.com/4', title: 'four', endIndex: 2 },
  ];
  const html = render('😀a `code`', citations);
  assert.match(html, /😀a<a[^>]*aria-label="one"[^>]*>\[1\]<\/a><a[^>]*aria-label="two"[^>]*>\[2\]<\/a>/);
  assert.match(html, /<code>code<\/code>/);
  assert.match(html, /Sources: .*\[3\].*\[4\]/);
});

test('rejects HTML, images, and unsafe links while retaining safe external links', () => {
  const html = render('<script>alert(1)</script>\n\n![tracking](https://example.com/pixel) [bad](javascript:alert(1)) [relative](/path) [good](https://example.com)', [
    { url: 'javascript:alert(1)', title: 'bad' }, { url: 'https://user:pass@example.com', title: 'credentials' },
  ]);
  assert.doesNotMatch(html, /<script|<img|javascript:|user:pass|href="\/path/);
  assert.match(html, /href="https:\/\/example.com\/"/);
});
