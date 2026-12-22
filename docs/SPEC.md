# TutorPoint

## Overview

TutorPoint is a lightweight, agentic desktop application that helps people learn to use complicated desktop applications.

## Core use case

1. A user wants to accomplish a task in a complicated application.
2. They ask TutorPoint how to do it.
3. TutorPoint guides them through the task step by step, like a professional working alongside them, until it is complete.

## Interaction boundary

- The user is the only one who interacts with the target application.
- TutorPoint instructs the user; it does not operate the application on the user's behalf.

## Guidance style

- Start with a very brief summary of the overall steps needed to accomplish the task.
- Then guide the user step by step, explaining each step in greater detail—including why it matters—as it comes up.
- Adjust the number and detail of steps to the user's apparent familiarity. A beginner may need more explanation; someone who appears experienced should not be burdened with unnecessary basics.
- Maintain a collaborative, respectful tutor-like tone: help the user learn without sounding condescending.

## Platform and application scope

- Start with a Windows-first design. Supporting macOS is not part of the current scope and can be reconsidered later.
- TutorPoint should be application-agnostic, aiming to help with different desktop applications rather than requiring an app-specific integration for each one.
- Local documentation and RAG are not initial requirements; they can be considered later.

## UI presentation

- TutorPoint should appear as a small, minimalist overlay that stays out of the user's way and reduces friction between the user and their goal.
- The visual direction should feel sleek and translucent, with a liquid-glass-inspired look.
- Exact UI design details will be decided later.

## Interaction modes

- Voice input and/or output could be valuable in the final product, but are not required for the MVP and should be deferred.

## Low-friction task understanding

- TutorPoint should infer the user's relative experience from both their question and the screen, then adapt the guidance accordingly.
- TutorPoint should infer which software the user is using from the prompt and screen rather than requiring the user to identify it up front.
- If the request or context is unclear or ambiguous, TutorPoint should clarify with the user before guiding them. If the request is clear, it can begin without unnecessary questions; the agent decides when clarification is needed.

## Screen awareness

- TutorPoint should be able to see the full screen.
- The user can also click and drag to select a screen region to emphasize, similar to a snipping tool.
- The user should always have an option to ask TutorPoint to verify the screen and update its instructions if needed.
- TutorPoint should automatically check the screen when the user selects **Done** to confirm completion of the current step and assess whether the guidance is working as intended.
- More generally, TutorPoint should check the screen when an expected change could affect the next instruction, such as a dialog opening.

## Adaptive guidance

- TutorPoint should be flexible rather than rigidly following its initial route. It can revise the guidance whenever screen evidence or user input indicates a change is needed.
- If a step does not work as expected, TutorPoint should use the user's feedback and available screen context to diagnose the situation and adapt the plan.
- When it changes direction, TutorPoint should briefly explain what changed so the user can follow the reasoning and learn, without being condescending.

## Session navigation and progress

- Users proceed at their own pace; TutorPoint should not automatically advance just because they click a control mentioned in an instruction.
- The user can select **Done** to confirm they have completed the current step and move forward in the guidance.
- Users can navigate backward and forward through guidance steps with arrow buttons. Moving between already-presented steps should not necessarily trigger a screen check or another agent turn.

## Projects and task lifecycle

- TutorPoint organizes ongoing work into **projects**, rather than treating each conversation as a disposable chat. A project is equivalent to a chat or agent session: its context is preserved, and can be automatically compacted when it grows too large.
- Users can switch between projects, and a project may involve multiple applications.
- When the user is working in the same application, they should generally stay in the same project even when moving to a different item or task (for example, editing another image in Photoshop).
- If TutorPoint detects that the user has moved to something completely different, it should ask whether they want to start a new project with fresh context. If not, it should continue helping in the current project.
- Initially, the regular agent decides whether a context shift warrants suggesting a new project. A specialized decision model (for example, a JEV-style approach) may be considered later, but is not an initial requirement.
- After the user's overall task is complete, TutorPoint should ask whether they need more help with it.
- If they do, they can add a request in the context of what they have already worked through.
- If they do not, TutorPoint returns to a blank prompt within the same project. The previous task's instructions are no longer the active guidance, while the project itself remains available.

## Open questions

- How should TutorPoint appear alongside the target application—for example, as a separate window, a docked panel, or an overlay?
