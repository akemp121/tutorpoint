# Architecture decisions

## A-001: Desktop UI stack

- **Decision:** Build the Windows desktop application with Tauri 2 and a React + TypeScript frontend.
- **Rationale:** Package TutorPoint as a standalone desktop app while using CSS for the custom mockup-matched UI and Tauri's native window integration for Windows backdrop effects and window controls.
- **Validation:** Prototype the live desktop blur together with drag and resize behavior on Windows; adjust the effect or implementation if it degrades window interaction.

## A-002: Local project data location

- **Decision:** Store project data locally in TutorPoint's per-user Windows application-data directory; cloud synchronization is not part of this milestone.
- **Rationale:** Keep projects persistent for the current Windows user without requiring a user-selected folder or a cloud service.
- **Open:** The storage format and implementation remain to be selected.
