# PLAN-5 mocked browser smoke

This standalone smoke test runs the actual Vite app in a 320×340 Chromium viewport. It uses a browser-side Tauri IPC mock, fake key status (no key is provided), canned streaming responses, and localStorage-backed project persistence; all non-local network requests are blocked. It does not test the real native backend or API. It checks clarification and direct answers vs. plans, Markdown and raw protocol hiding, named step controls, Done with a failed save and retry, inline mid-step questions, historical navigation and reload, and completed plan history. It also checks that a background response does not switch projects or overwrite a separate draft.

Install dependencies with `npm ci`. Provide an existing Playwright installation separately (the project does not depend on it) and a compatible browser. From the repository root, for example in PowerShell:

```powershell
$env:PLAYWRIGHT_MODULE = 'C:\path\to\node_modules\playwright\index.mjs'
$env:CHROME_PATH = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
node tests/plan-5-browser-smoke.mjs
```

`CHROME_PATH` is optional when Playwright's Chromium is installed. The script starts Vite on 127.0.0.1:4179 and exits nonzero on failure. The port must be free. Streaming responses model the `TUTORING_DIRECTIVE` protocol in `src/tutoringProtocol.ts`; update the fixture if the integration changes that contract. This is a browser-level smoke, not a screen-reader or native-window accessibility audit.
