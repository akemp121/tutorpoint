# PLAN-1: Windows desktop shell and overlay

1. [ ] Scaffold the Windows 11 desktop application with Tauri 2, React, and TypeScript, including working development/build commands.
2. [x] Implement a compact, minimalist floating TutorPoint window with the liquid-glass styling and live background blur shown in the mockup.
3. [x] Build the initial shell with placeholder areas for project selection, task prompt, guidance, and step controls; leave their behavior for later subplans.
4. [x] Implement drag-to-move, user resizing, normal Windows z-order, minimize/exit controls, and restoration of the last window size and position; center on first launch and omit maximize/fullscreen.
5. [ ] Verify the glass treatment, drag, and resizing on Windows 11 while a target application is visible.

Tasks 2–4 are implemented but require the Windows verification in task 5. Task 1's frontend build passes; the native development and build commands still need verification on Windows with the Tauri prerequisites installed.
