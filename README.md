# TutorPoint

Windows 11 desktop shell built with Tauri 2, React, and TypeScript.

## Development on Windows

Install Node.js, the Microsoft C++ Build Tools, Rust, and WebView2 as described in the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/). From a Windows terminal in the project directory:

```powershell
npm ci
npm run tauri -- dev
```

Keep the development command in its terminal and stop it with Ctrl+C when finished; wait for it to exit before closing the terminal or starting another session. Tauri starts Vite via `beforeDevCommand`; do not also start `npm run dev` separately. Vite uses port 1420 with `strictPort`, so an existing listener prevents startup rather than choosing another port. If startup reports the port is in use, inspect the listener and its command line before stopping anything; do not terminate unrelated or other users' processes. Abruptly terminating a terminal or launcher can leave child processes behind.

To build the standalone executable, run `npm run tauri -- build`. The executable is produced in `src-tauri/target/release/`; installer packaging is deferred. `npm run build` checks and builds the frontend alone.

Projects, drafts, and screenshot metadata are stored in `projects.json` in the per-user Tauri application-data directory (`%APPDATA%\com.tutorpoint.app` on Windows). Screenshot files are stored locally alongside project data. The region icon in the prompt box attaches a full screenshot of the enabled displays with the selected region marked. Settings let you choose displays and set preferences for future agent-initiated captures and visual callouts. OpenAI conversation is available with your own API key; structured step-by-step tutoring and automatic capture are not yet implemented. The title bar can be dragged, and the window can be resized from its edges and corners. Size and position are restored on relaunch.

## Connect OpenAI

In TutorPoint, open **Settings → OpenAI**, enter your own OpenAI API key, and select **Save key**. TutorPoint keeps the key in Windows Credential Manager. Do not paste it into a prompt or a repository file. Removing it from TutorPoint does not revoke it at OpenAI.

GPT-6 Luna with High thinking is the default. Settings also offers GPT-6.1 Terra and GPT-6.2 Sol, Low/Medium/High thinking, and a web search toggle. Requests send prompts and attached screenshots to OpenAI and can use your API credits. TutorPoint keeps project history locally and requests that OpenAI not store response objects; other provider processing and [retention rules](https://developers.openai.com/api/docs/guides/your-data) may still apply.

## Windows verification

With another application visible behind TutorPoint, check that the backdrop is blurred and translucent, the title bar drags, all edges and corners resize, minimize and close work, and normal window stacking is respected. Close and reopen to check geometry restoration; on a fresh install, verify that the window starts centered. Also check behavior across display changes and Windows transparency settings. For header dragging, try the title, empty space, and the spaces around the window controls; confirm both controls still work and the top edge and corners resize instead of moving the window. The Windows release build and process launch have been checked; these interactive checks remain outstanding.

### Screen capture verification

- Select two regions with an application change in between. Confirm the two numbered draft thumbnails show different states and that neither the grey selection overlay nor TutorPoint appears in either image. Try Escape and a click without dragging; neither should add an attachment.
- Restart with an unsent screenshot, then send the first prompt. Open its thumbnail to verify the full desktop and region boundary. Switch projects, remove a draft screenshot, and delete a project to verify screenshot isolation and cleanup.
- Disable all displays with automatic capture enabled and try sending a prompt; TutorPoint should explain how to proceed. Disable automatic capture and try a text-only prompt again.
- On Windows with multiple displays at different scaling levels, drag across enabled displays, then disable one display and repeat. Check for blank gaps, the correct expanded boundary, and preference persistence after disconnecting and reconnecting a disabled display.

### Live OpenAI verification

- Using your own key in **Settings → OpenAI**, send a short prompt with Luna. Confirm text streams, the project appears when text begins, and a title appears after the response completes. Switch away and reopen; send a follow-up that refers to the first answer.
- Try a prompt with one marked screenshot and a web search requiring an up-to-date source. Confirm the rectangle is understood and any citation opens in the default browser. Toggle search off and send again to verify it stays off for new requests.
- After a response starts, select **Stop**, then verify the partial answer remains marked interrupted and the editable prompt is restored. Close/reopen, and verify the draft, screenshots, and completed responses are still available.
- Smoke-test Terra and Sol with the desired thinking setting. For a long representative project, check continuation and visual recall after compaction; the original screenshots should remain available in history.

## Window material

The window uses native Acrylic with a neutral tint that follows the system light/dark theme. Reduced-transparency and forced-colors media queries request an opaque, accessible surface. Acrylic depends on the Windows version, transparency settings, compositor, and window configuration, and does not guarantee live refraction of arbitrary application pixels. WebView2 exposure of the Windows transparency setting through `prefers-reduced-transparency` remains unverified.
