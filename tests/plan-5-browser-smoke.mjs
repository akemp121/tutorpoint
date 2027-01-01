// Run with PLAYWRIGHT_MODULE pointing to an installed playwright/index.mjs.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const modulePath = process.env.PLAYWRIGHT_MODULE;
if (!modulePath) throw new Error('Set PLAYWRIGHT_MODULE to an installed Playwright index.mjs; see tests/plan-5-browser-smoke.md');
const { chromium } = await import(pathToFileURL(resolve(modulePath)).href);
const port = 4179;
const server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(port), '--strictPort'], { stdio: 'inherit' });
let browser;
try {
  let ready = false;
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(`http://127.0.0.1:${port}/`)).ok) { ready = true; break; } } catch {}
    if (server.exitCode !== null) break;
    await new Promise(r => setTimeout(r, 100));
  }
  assert.ok(ready, 'Vite did not start');
  browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  const context = await browser.newContext({ viewport: { width: 320, height: 340 } });
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    return url.hostname === '127.0.0.1' && url.port === String(port) ? route.continue() : route.abort();
  });
  await context.addInitScript(() => {
    const callbacks = new Map(), listeners = new Map();
    let next = 1;
    const emit = (requestId, type, data) => {
      for (const [id, callback] of listeners) if (id === 'openai-event') callbacks.get(callback)?.({ event: id, id: callback, payload: { requestId, type, data } });
    };
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener(event) { listeners.delete(event); } };
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main', windowLabel: 'main' } },
      transformCallback(callback) { const id = next++; callbacks.set(id, callback); return id; },
      unregisterCallback(id) { callbacks.delete(id); },
      async invoke(command, args = {}) {
        switch (command) {
          case 'plugin:event|listen': listeners.set(args.event, args.handler); return args.handler;
          case 'plugin:event|unlisten': return;
          case 'read_projects': return localStorage.getItem('smoke-projects');
          case 'write_projects': {
            if (window.__failNextSave) { window.__failNextSave = false; throw new Error('Mocked storage failure'); }
            localStorage.setItem('smoke-projects', args.value); return;
          }
          case 'list_capture_monitors': return [{ id: 'mock-monitor', name: 'Mock monitor' }];
          case 'ai_key_status': return true; // No key exists; only the status is mocked.
          case 'openai_cancel': return;
          case 'openai_start': {
            const title = args.body.instructions?.includes('short, plain-text project title');
            const preflight = args.body.text?.format?.name === 'screen_decision';
            const inputs = args.body.input ?? [];
            const user = [...inputs].reverse().find(item => item.role === 'user');
            const prompt = user?.content?.find(part => part.type === 'input_text')?.text ?? '';
            let text;
            if (title) text = 'Smoke project';
            else if (preflight) text = JSON.stringify({ kind: 'continue', explanation: 'No screen check needed.' });
            else if (prompt.includes('Clarify')) text = 'Which **application** are you using?';
            else if (prompt.includes('Build plan')) text = 'TUTORING_DIRECTIVE ' + JSON.stringify({ kind: 'plan', mode: 'new', overview: 'A **small** plan.', steps: ['Open **Settings**.', 'Choose the *blue* option.'] });
            else if (prompt.includes('Another plan')) text = 'TUTORING_DIRECTIVE ' + JSON.stringify({ kind: 'plan', mode: 'new', overview: 'A second plan.', steps: ['Finish the second task.'] });
            else if (prompt.includes('Background task')) text = 'TUTORING_DIRECTIVE ' + JSON.stringify({ kind: 'plan', mode: 'new', overview: 'Background overview.', steps: ['First background instruction.'] });
            else if (prompt.includes('Mid-step question')) text = 'An inline answer.';
            else text = 'A direct **answer**.';
            const complete = () => {
              emit(args.requestId, 'event', { type: 'response.completed', response: { output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text, annotations: [] }] }] } });
              emit(args.requestId, 'done', null);
            };
            setTimeout(() => {
              emit(args.requestId, 'event', { type: 'response.output_text.delta', delta: text });
              if (!title && !preflight && /Background task|Mid-step question/.test(prompt)) window.__finishSmokeAnswer = complete;
              else setTimeout(complete, 100);
            }, 30);
            return;
          }
          default: throw new Error(`Unexpected mocked IPC: ${command}`);
        }
      },
    };
    window.__smokeLeaks = [];
    new MutationObserver(() => {
      const text = document.body?.innerText ?? '';
      if (/TUTORING_DIRECTIVE|"kind"\s*:|\*\*small\*\*/.test(text)) window.__smokeLeaks.push(text);
    }).observe(document, { subtree: true, childList: true, characterData: true });
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${port}/`);
  const byRole = (role, name) => page.getByRole(role, { name, exact: true });
  const wait = async locator => locator.waitFor({ state: 'visible', timeout: 10000 });
  const send = async text => { await byRole('textbox', 'Describe your task').fill(text); await byRole('button', 'Send task').click(); };
  await send('Clarify this');
  await wait(page.getByText('Which application are you using?', { exact: true }));
  assert.equal(await byRole('region', 'Current guidance').count(), 0, 'clarification must not create a plan');
  assert.equal(await page.locator('strong').filter({ hasText: 'application' }).count(), 1, 'Markdown emphasis rendered');
  await send('A direct question');
  await wait(page.getByText('A direct answer.', { exact: true }));
  assert.equal(await byRole('region', 'Current guidance').count(), 0, 'direct answer must not create a plan');
  await send('Build plan');
  await wait(byRole('region', 'Current guidance'));
  const guidance = byRole('region', 'Current guidance');
  await wait(guidance.getByText('Step 1 of 2'));
  assert.deepEqual(await page.evaluate(() => window.__smokeLeaks), [], 'raw protocol or Markdown framing leaked during streaming');
  assert.equal(await byRole('button', 'Previous step').isDisabled(), true);
  assert.equal(await byRole('button', 'Next presented step').isDisabled(), true);
  assert.equal(await guidance.locator('strong').filter({ hasText: 'Settings' }).count(), 1);
  await page.evaluate(() => { window.__failNextSave = true; });
  await byRole('button', 'Done').click();
  await wait(page.getByText('Step progress could not be saved. Press Done to try again.'));
  await wait(guidance.getByText('Step 1 of 2'));
  await byRole('button', 'Done').click();
  await wait(guidance.getByText('Step 2 of 2'));
  await send('Mid-step question');
  await page.waitForFunction(() => typeof window.__finishSmokeAnswer === 'function');
  assert.equal(await byRole('button', 'Done').isDisabled(), true);
  assert.equal(await byRole('button', 'Previous step').isEnabled(), true);
  await page.evaluate(() => { window.__finishSmokeAnswer(); delete window.__finishSmokeAnswer; });
  await wait(page.getByText('An inline answer.'));
  assert.equal(await byRole('button', 'Return to guidance').count(), 0);
  await guidance.scrollIntoViewIfNeeded();
  await wait(guidance.getByText('Step 2 of 2'));
  await byRole('button', 'Previous step').click();
  await wait(guidance.getByText('Step 1 of 2'));
  assert.equal(await byRole('button', 'Done').isDisabled(), true, 'historical step cannot be completed again');
  await page.reload();
  await wait(guidance.getByText('Step 1 of 2'));
  assert.equal(await byRole('button', 'Done').isDisabled(), true);
  await byRole('button', 'Next presented step').click();
  await wait(guidance.getByText('Step 2 of 2'));
  await byRole('button', 'Done').click();
  await wait(guidance.getByText('Task completed'));
  await send('Another plan');
  await wait(guidance.getByText('Step 1 of 1'));
  await wait(page.getByText('Previous plan', { exact: false }));
  await page.reload();
  await wait(guidance.getByText('Step 1 of 1'));
  await page.getByText('Previous plan', { exact: false }).click();
  await wait(page.getByText('Open Settings.', { exact: true }));
  const newProject = page.getByRole('button', { name: 'New Project' });
  await newProject.click();
  await send('Background task');
  await page.waitForFunction(() => typeof window.__finishSmokeAnswer === 'function');
  await newProject.click();
  await byRole('textbox', 'Describe your task').fill('A separate draft');
  await page.evaluate(() => { window.__finishSmokeAnswer(); delete window.__finishSmokeAnswer; });
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('smoke-projects')).projects.some(project =>
    project.tutoring?.plans.some(plan => plan.overview === 'Background overview.')));
  assert.equal(await byRole('textbox', 'Describe your task').inputValue(), 'A separate draft');
  assert.equal(await guidance.count(), 0, 'background result must not switch projects');
  assert.deepEqual(errors, [], 'background generation emitted no browser errors');
  assert.deepEqual(await page.evaluate(() => window.__smokeLeaks), [], 'raw protocol or Markdown framing leaked into visible UI');
  assert.deepEqual(errors, [], 'uncaught browser errors');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'horizontal page overflow');
  console.log('PASS PLAN-5 mocked 320x340 smoke');
} finally {
  await browser?.close();
  server.kill();
}
