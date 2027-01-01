# TutorPoint build plan

High-level build milestones. Before starting a milestone, detail it in the matching `docs/subplans/PLAN-<number>.md`.

1. Build the Windows desktop shell and minimalist TutorPoint overlay.
2. Implement persistent projects, project switching, context continuity, and project deletion.
3. Add event-driven screen capture, region selection, saved checkpoints, and the visual-callout setting; defer callout rendering and AI placement to milestone 6.
4. Connect TutorPoint to a cloud AI service using BYOK, starting with OpenAI GPT-6 Luna.
5. Build the step-by-step tutoring experience, including adaptive instruction detail, clarification, user-paced navigation, and task completion.
6. Add screen-grounded tutoring and flexible mid-task help, including:
   - Agent-initiated captures at useful checkpoints, with one-time permission when automatic capture is off.
   - User-requested screen checks at any point.
   - Saved checkpoint history and tracking of the latest relevant screen state.
   - Screen-grounded diagnosis, plan revision, and optional AI-placed visual callouts.
   - Fresh-project suggestions after major context shifts, while allowing users to stay in the current project.
7. Test and tune the end-to-end experience across varied Windows applications, then package the MVP.
8. Add TutorPoint-provided API access alongside BYOK for the fuller product.
