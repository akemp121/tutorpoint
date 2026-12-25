# Architecture decisions

## A-001: Desktop UI stack

- **Decision:** Build the Windows desktop application with Tauri 2 and a React + TypeScript frontend.
- **Rationale:** Package TutorPoint as a standalone desktop app while using CSS for the custom mockup-matched UI and Tauri's native window integration for Windows backdrop effects and window controls.
- **Validation:** Prototype the live desktop blur together with drag and resize behavior on Windows; adjust the effect or implementation if it degrades window interaction.
