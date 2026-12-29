# TutorPoint

Windows 11 desktop shell built with Tauri 2, React, and TypeScript.

## Development on Windows

Install Node.js, the Microsoft C++ Build Tools, Rust, and WebView2 as described in the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/). From a Windows terminal in the project directory:

```powershell
npm ci
npm run tauri -- dev
```

To build the standalone executable, run `npm run tauri -- build`. The executable is produced in `src-tauri/target/release/`; installer packaging is deferred. `npm run build` checks and builds the frontend alone.

The prompt, guidance, project, and settings controls are placeholders. The title bar can be dragged, and the window can be resized from its edges and corners. Size and position are restored on relaunch.

## Windows verification

With another application visible behind TutorPoint, check that the backdrop is blurred and translucent, the title bar drags, all edges and corners resize, minimize and close work, and normal window stacking is respected. Close and reopen to check geometry restoration; on a fresh install, verify that the window starts centered. Also check behavior across display changes and Windows transparency settings. For header dragging, try the title, empty space, and the spaces around the window controls; confirm both controls still work and the top edge and corners resize instead of moving the window. Native build and these checks have not yet been verified on Windows.
