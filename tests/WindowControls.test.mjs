import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

const server = await createServer({ server: { middlewareMode: true, hmr: false }, appType: 'custom' });
const { restoreAlwaysOnTop, changeAlwaysOnTop, alwaysOnTopStorageKey } = await server.ssrLoadModule('/src/alwaysOnTop.ts');
const { AlwaysOnTopToggle, ScreenCheckButton } = await server.ssrLoadModule('/src/WindowControls.tsx');
test.after(() => server.close());

function fixture(saved = null) {
  let state = false, preference = saved;
  const writes = [];
  return {
    window: { async isAlwaysOnTop() { return state; }, async setAlwaysOnTop(value) { writes.push(value); state = value; } },
    storage: { getItem(key) { assert.equal(key, alwaysOnTopStorageKey); return preference; }, setItem(key, value) { assert.equal(key, alwaysOnTopStorageKey); preference = value; } },
    writes, get preference() { return preference; },
  };
}

test('defaults to normal stacking and restores only explicit opt-in across restart', async () => {
  const first = fixture();
  assert.equal(await restoreAlwaysOnTop(first.window, first.storage), false);
  assert.deepEqual(first.writes, []);
  assert.equal(await changeAlwaysOnTop(first.window, first.storage, false), true);
  assert.equal(first.preference, 'true');
  const restarted = fixture(first.preference);
  assert.equal(await restoreAlwaysOnTop(restarted.window, restarted.storage), true);
  assert.deepEqual(restarted.writes, [true]);
  assert.equal(await changeAlwaysOnTop(restarted.window, restarted.storage, true), false);
  assert.equal(restarted.preference, 'false');
  const next = fixture(restarted.preference);
  assert.equal(await restoreAlwaysOnTop(next.window, next.storage), false);
  assert.deepEqual(next.writes, []);
});

test('does not persist a failed or unconfirmed change and propagates storage failures', async () => {
  const f = fixture();
  await assert.rejects(changeAlwaysOnTop({ ...f.window, async setAlwaysOnTop() { throw Error('denied'); } }, f.storage, false));
  assert.equal(f.preference, null);
  await assert.rejects(changeAlwaysOnTop({ ...f.window, async setAlwaysOnTop() {} }, f.storage, false));
  assert.equal(f.preference, null);
  await assert.rejects(changeAlwaysOnTop(f.window, { ...f.storage, setItem() { throw Error('storage'); } }, false));
  assert.equal(await f.window.isAlwaysOnTop(), true);
  await assert.rejects(restoreAlwaysOnTop(f.window, { ...f.storage, getItem() { throw Error('storage'); } }));
});

test('controls expose accessible state, icon, tooltip and disabled behavior', () => {
  const lock = renderToStaticMarkup(React.createElement(AlwaysOnTopToggle));
  assert.match(lock, /aria-label="Always on top"/);
  assert.match(lock, /aria-pressed="false"/);
  assert.match(lock, /disabled=""/);
  let clicks = 0;
  const props = { disabled: false, onClick: () => clicks++ };
  const button = ScreenCheckButton(props);
  assert.equal(button.props['aria-label'], 'Check screen');
  assert.equal(button.props.title, 'Check screen');
  assert.equal(button.props.type, 'button');
  button.props.onClick();
  assert.equal(clicks, 1);
  const html = renderToStaticMarkup(React.createElement(ScreenCheckButton, { ...props, disabled: true }));
  assert.match(html, /disabled=""/);
  assert.match(html, /<svg/);
});
