// Run with PLAYWRIGHT_MODULE and, optionally, CHROME_PATH pointing to existing installations.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

if (!process.env.PLAYWRIGHT_MODULE) throw new Error('Set PLAYWRIGHT_MODULE to an installed Playwright index.mjs');
const { chromium } = await import(pathToFileURL(resolve(process.env.PLAYWRIGHT_MODULE)).href);
const port = 4182;
const server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(port), '--strictPort', '--bypass-lock'], { stdio: 'inherit' });
let browser;
try {
  let ready = false;
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(`http://127.0.0.1:${port}/`)).ok) { ready = true; break; } } catch {}
    if (server.exitCode !== null) break;
    await new Promise(resolve => setTimeout(resolve, 100));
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
    window.__captures = 0; window.__callouts = []; window.__decisions = []; window.__postDoneAttempts = 0; window.__releaseRetry = null; window.__alwaysOnTop = false;
    const emit = (requestId, type, data) => {
      for (const [event, callback] of listeners) if (event === 'openai-event') callbacks.get(callback)?.({ event, id: callback, payload: { requestId, type, data } });
    };
    window.__emitNative = (event, payload) => { const callback = listeners.get(event); if (callback) callbacks.get(callback)?.({ event, id: callback, payload }); };
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener(event) { listeners.delete(event); } };
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main', windowLabel: 'main' } },
      transformCallback(callback) { const id = next++; callbacks.set(id, callback); return id; },
      unregisterCallback(id) { callbacks.delete(id); },
      async invoke(command, args = {}) {
        switch (command) {
          case 'plugin:event|listen': listeners.set(args.event, args.handler); return args.handler;
          case 'plugin:event|unlisten': return;
          case 'read_projects': return localStorage.getItem('plan6-smoke');
          case 'write_projects': localStorage.setItem('plan6-smoke', args.value); return;
          case 'list_capture_monitors': return [{ id: 'monitor', name: 'Mock monitor' }];
          case 'ai_key_status': return true;
          case 'automatic_capture': window.__captures++; return { id: `capture-${window.__captures}`, capturedAt: Date.now(), width: 1, height: 1, region: null };
          case 'read_capture': {
            const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
            const encoded = canvas.toDataURL('image/png').split(',')[1];
            return Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
          }
          case 'plugin:window|is_always_on_top': return window.__alwaysOnTop;
          case 'plugin:window|set_always_on_top': window.__alwaysOnTop = args.value; return;
          case 'show_visual_diagram': window.__callouts.push({ command, args }); return true;
          case 'close_visual_callout_item': window.__callouts.push({ command, args }); return;
          case 'show_visual_callout': window.__callouts.push({ command, args }); return true;
          case 'dismiss_visual_callout': window.__callouts.push({ command }); return;
          case 'openai_cancel': return;
          case 'openai_start': {
            const title = args.body.instructions?.includes('short, plain-text project title');
            const preflight = args.body.text?.format?.name === 'screen_decision';
            const user = [...(args.body.input ?? [])].reverse().find(item => item.role === 'user');
            const prompt = user?.content?.find(part => part.type === 'input_text')?.text ?? '';
            let text;
            if (title) text = 'Screen project';
            else if (preflight) {
              const input = JSON.parse(prompt); window.__decisions.push(input);
              if (input.prompt === 'Preflight service failure') { setTimeout(() => emit(args.requestId, 'error', { message: 'Mock preflight failure' }), 10); return; }
              text = input.prompt === 'Malformed preflight' ? '{invalid' : JSON.stringify({ kind: input.phase === 'post_done' || input.prompt === 'Build plan' || input.prompt === 'Need another tip' ? 'agent_capture' : input.prompt.startsWith('Unrelated') ? 'fresh_project' : 'continue', explanation: 'This is a different task.' });
            }
            else if (prompt.includes('Side question about step one')) text = 'Step one follow-up answer.';
            else if (prompt.includes('Build plan')) text = 'TUTORING_DIRECTIVE ' + JSON.stringify({ kind: 'plan', mode: 'new', overview: 'A plan.', steps: ['Open settings.', 'Choose an option.'] });
            else if (prompt.includes('Please check my screen')) text = 'TUTORING_DIRECTIVE ' + JSON.stringify({ kind: 'answer', text: 'The screenshot is inconclusive.', callout: { captureId: 'capture-2', label: 'Target', confidence: 0.99, rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 } } });
            else if (prompt.includes('marked the previous step Done')) {
              window.__postDoneAttempts++;
              if (window.__postDoneAttempts === 1) { setTimeout(() => emit(args.requestId, 'error', { message: 'Mock analysis failure' }), 10); return; }
              await new Promise(resolve => { window.__releaseRetry = resolve; });
              text = 'Checkpoint verified.';
            }
            else if (prompt.includes('Revise this')) text = 'TUTORING_DIRECTIVE ' + JSON.stringify({ kind: 'revise', explanation: 'Updated guidance.', steps: ['Try the revised step.'] });
            else text = 'Here is another tip.';
            setTimeout(() => {
              emit(args.requestId, 'event', { type: 'response.output_text.delta', delta: text });
              emit(args.requestId, 'event', { type: 'response.completed', response: { output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text, annotations: [] }] }] } });
              emit(args.requestId, 'done', null);
            }, 10);
            return;
          }
          default: throw new Error(`Unexpected mocked IPC: ${command}`);
        }
      },
    };
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${port}/`);
  const role = (type, name) => page.getByRole(type, { name, exact: true });
  const wait = locator => locator.waitFor({ state: 'visible', timeout: 10000 });
  const lock = role('button', 'Always on top');
  await wait(lock);
  await page.waitForFunction(() => !document.querySelector('button[aria-label="Always on top"]')?.disabled);
  assert.equal(await lock.getAttribute('aria-pressed'), 'false');
  await lock.click();
  await page.waitForFunction(() => document.querySelector('button[aria-label="Always on top"]')?.getAttribute('aria-pressed') === 'true');
  assert.equal(await page.evaluate(() => window.__alwaysOnTop), true);
  await lock.click();
  await page.waitForFunction(() => document.querySelector('button[aria-label="Always on top"]')?.getAttribute('aria-pressed') === 'false');
  assert.equal(await page.evaluate(() => window.__alwaysOnTop), false);
  const composer = role('textbox', 'Describe your task');
  const send = async text => { await composer.fill(text); await role('button', 'Send task').click(); };
  try { await send('Build plan'); }
  catch (error) { console.error('Page at startup failure:', await page.locator('body').innerText(), errors); throw error; }
  await wait(page.getByText('Step 1 of 2', { exact: true }));
  assert.equal(await page.evaluate(() => window.__captures), 1, 'initial visual task agent decision captures automatically');
  assert.ok(await page.evaluate(() => window.__decisions.some(x => x.phase === 'user_prompt' && x.prompt === 'Build plan')), 'initial decision was requested');
  await send('Side question about step one');
  await wait(page.getByText('Step one follow-up answer.', { exact: true }));
  await role('button', 'Return to step 1').click();
  assert.equal(await page.evaluate(() => document.activeElement?.textContent?.includes('Step 1 of 2')), true, 'return focuses step 1 guidance');
  assert.equal(await page.evaluate(() => window.__captures), 1, 'side question preserves capture count');
  assert.equal(await role('button', 'Check screen').getAttribute('title'), 'Check screen');
  assert.equal(await role('button', 'Check screen').locator('svg').count(), 1, 'screen check has an icon');
  await composer.fill('A draft to keep');
  await role('button', 'Check screen').click();
  try { await wait(page.getByText('The screenshot is inconclusive.', { exact: true })); }
  catch (error) { console.error('Page at screen-check failure:', await page.locator('body').innerText()); throw error; }
  const checkCard = page.getByRole('region', { name: 'Screen check' }).last();
  assert.equal(await checkCard.getByText('Screen check', { exact: true }).count(), 1);
  assert.equal(await checkCard.getByRole('status').innerText(), 'Analysis complete');
  await wait(checkCard.getByRole('button', { name: 'View screen-check screenshot' }).locator('img'));
  assert.equal(await page.getByText('Please check my screen against the current task and relevant guidance. Assess whether the visible work is on track so far.', { exact: true }).count(), 0, 'synthetic manual check prompt is not displayed');
  assert.equal(await composer.inputValue(), 'A draft to keep', 'dedicated check preserves unrelated draft');
  assert.equal(await page.evaluate(() => window.__captures), 2);
  await wait(page.getByText('Dismiss highlights', { exact: true }));
  const diagram = await page.evaluate(() => window.__callouts.find(x => x.command === 'show_visual_diagram'));
  assert.equal(diagram.args.captureId, 'capture-2');
  assert.deepEqual(diagram.args.parts.map(part => part.key), ['part-1']);
  await page.getByText('Dismiss highlights', { exact: true }).click();
  await role('button', 'Dismiss highlight 1: Target').click();
  await page.waitForFunction(() => window.__callouts.some(x => x.command === 'close_visual_callout_item'));
  assert.deepEqual(await page.evaluate(() => window.__callouts.find(x => x.command === 'close_visual_callout_item').args), { generation: diagram.args.generation, key: 'part-1' });
  await page.evaluate(generation => window.__emitNative('visual-callout-closed', { generation, key: 'part-1' }), diagram.args.generation);
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('plan6-smoke')).projects[0].screenChecks?.some(check => check.id === 'capture-2'));
  await role('button', 'Done').click();
  await wait(role('button', 'Retry screen analysis'));
  assert.equal(await page.getByText('Choose an option.', { exact: true }).count(), 0, 'next step hidden after failure');
  assert.equal(await page.evaluate(() => window.__captures), 3, 'post-Done agent decision captures automatically');
  assert.ok(await page.evaluate(() => window.__decisions.some(x => x.phase === 'post_done')), 'post-Done decision was requested');
  await role('button', 'Retry screen analysis').click();
  await page.waitForFunction(() => window.__releaseRetry !== null);
  assert.equal(await page.getByText('Choose an option.', { exact: true }).count(), 0, 'next step hidden during retry');
  assert.equal(await page.evaluate(() => window.__captures), 3, 'retry reuses checkpoint');
  await page.evaluate(() => window.__releaseRetry());
  await wait(page.getByText('Choose an option.', { exact: true }));
  const history = page.locator('details').filter({ has: page.getByText('Other step follow-ups', { exact: true }) });
  await wait(history.getByText('Other step follow-ups', { exact: true }));
  assert.equal(await page.getByText('Step one follow-up answer.', { exact: true }).isVisible(), false, 'previous step follow-up is hidden');
  await history.getByText('Other step follow-ups', { exact: true }).click();
  await history.getByText('Follow-ups for step 1', { exact: true }).click();
  await wait(history.getByText('Step one follow-up answer.', { exact: true }));
  await history.getByRole('button', { name: 'Return to step 1', exact: true }).click();
  assert.equal(await page.evaluate(() => document.activeElement?.textContent?.includes('Step 1 of 2')), true, 'history return focuses step 1 guidance');
  await role('button', 'Next presented step').click();
  await wait(page.getByText('Choose an option.', { exact: true }));
  assert.equal(await page.getByText('The user marked the previous step Done. Assess whether the visible result of that step is on track for the task. Do not mark further steps complete or add work to a completed task.', { exact: true }).count(), 0, 'synthetic post-Done prompt is not displayed');
  const checkpoint = await page.evaluate(() => JSON.parse(localStorage.getItem('plan6-smoke')).projects[0]);
  assert.equal(checkpoint.screenChecks.at(-1).id, 'capture-3');
  assert.equal(checkpoint.prompts.at(-1).screenCheckCaptureId, 'capture-3', 'successful retry analyzes saved checkpoint');
  assert.equal(checkpoint.pendingPostDoneCheck, false);
  await page.getByRole('button', { name: /Settings/ }).click();
  await page.getByLabel('Automatic capture', { exact: true }).uncheck();
  await role('button', 'Back').click();
  await send('Need another tip');
  await wait(role('dialog', 'Screen check permission'));
  await role('button', 'Dismiss').click();
  await wait(role('button', 'Review permission'));
  await role('button', 'Review permission').click();
  await role('button', 'Continue without capture').click();
  await wait(page.getByText('Here is another tip.', { exact: true }));
  assert.equal(await page.evaluate(() => window.__captures), 3, 'declining does not capture');
  await send('Revise this');
  try { await wait(page.getByText('Try the revised step.', { exact: true })); }
  catch (error) { console.error('Page at revision failure:', await page.locator('body').innerText()); throw error; }
  assert.equal(await page.getByText('Superseded guidance', { exact: true }).count(), 1);
  await page.getByRole('button', { name: /Settings/ }).click();
  await page.getByLabel('Automatic capture', { exact: true }).check();
  await role('button', 'Back').click();
  for (const prompt of ['Malformed preflight', 'Preflight service failure']) {
    const before = await page.getByText('Here is another tip.', { exact: true }).count();
    await send(prompt);
    await page.waitForFunction(({ text, count }) => [...document.querySelectorAll('*')].filter(node => node.textContent === text && node.children.length === 0).length > count, { text: 'Here is another tip.', count: before });
    assert.equal(await page.evaluate(() => window.__captures), 3, `${prompt} must not capture`);
    assert.ok(await page.evaluate(value => window.__decisions.some(x => x.prompt === value), prompt));
  }
  await page.getByRole('button', { name: /New Project/ }).click();
  await composer.fill('Existing blank draft');
  await page.getByRole('button', { name: /Projects/ }).click();
  await page.locator('.project-open').first().click();
  await send('Unrelated stay');
  await wait(role('dialog', 'New project suggestion'));
  await role('button', 'Stay in current project').click();
  await wait(page.getByText('Here is another tip.', { exact: true }).last());
  await send('Unrelated transfer');
  await wait(role('dialog', 'New project suggestion'));
  await wait(page.getByText('Your New Project draft already contains unsent work. Choose which draft to keep.', { exact: true }));
  await role('button', 'Replace New Project draft with this request').click();
  await page.waitForFunction(() => document.querySelector('textarea[aria-label="Describe your task"]')?.value === 'Unrelated transfer');
  assert.equal(await composer.inputValue(), 'Unrelated transfer');
  assert.deepEqual(errors, []);
  console.log('PASS PLAN-6 mocked browser smoke');
} finally {
  await browser?.close();
  server.kill();
}
