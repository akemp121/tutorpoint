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

With another application visible behind TutorPoint, check that the backdrop is blurred and translucent, the title bar drags, all edges and corners resize, minimize and close work, and normal window stacking is respected. Close and reopen to check geometry restoration; on a fresh install, verify that the window starts centered. Also check behavior across display changes and Windows transparency settings. For header dragging, try the title, empty space, and the spaces around the window controls; confirm both controls still work and the top edge and corners resize instead of moving the window. The Windows release build and process launch have been checked; these interactive checks remain outstanding.

## Glass comparison

Use the **Glass** selector below the title bar to switch between the original native Acrylic, a layered CSS tint without desktop blur, and Windows Mica. Selection is temporary and starts on Acrylic at launch. The switch clears the previous native effect before applying the next one; if the Tauri call reports an error, the UI uses a darker translucent tint. Tauri/Windows can silently decline a material, so a selected label does not guarantee that the compositor displayed it. Acrylic and Mica depend on Windows version, transparency settings, compositor, and window configuration; Mica generally draws from the desktop wallpaper, not the application behind the window. Neither promises live refraction of arbitrary app pixels. The CSS option does not blur other applications and does not use `backdrop-filter` as a desktop backdrop.

For a native comparison, cycle all three options over light and dark applications and the desktop, including moving content. Check each transition in both directions, transparency disabled, focus changes, and readability; also check drag, resizing, minimize and close at the minimum window size. Record the Windows build, display scaling and screenshots. This comparison remains outstanding; automated tests exercise requests, not compositor output.
