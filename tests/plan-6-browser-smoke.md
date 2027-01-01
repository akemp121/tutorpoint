# Plan 6 mocked browser smoke

Run from the repository root after `npm ci`, with a separately installed Playwright and compatible Chromium/Chrome. For example, in Git Bash on Windows:

```sh
PLAYWRIGHT_MODULE='C:/path/to/node_modules/playwright/index.mjs' \
CHROME_PATH='C:/Program Files/Google/Chrome/Application/chrome.exe' \
node tests/plan-6-browser-smoke.mjs
```

`CHROME_PATH` may be omitted when Playwright's bundled Chromium is installed. The test starts Vite on port 4182, blocks external network requests, and mocks Tauri IPC, captures, AI responses, and visual callout show/dismiss. It does not verify native capture, actual callout placement, or a live AI service.

Coverage includes draft preservation on screen check; callout show/dismiss IPC; a failed post-Done analysis followed by a delayed retry of the saved checkpoint, with the next step hidden until success; consent dismissal, reopening, and declining capture; guidance revision; and context-shift stay and transfer with a conflicting New Project draft.

Expected success: `PASS PLAN-6 mocked browser smoke`.
