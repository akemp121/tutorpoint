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

- The MVP supports Windows 11 only. Supporting other operating systems or Windows versions is out of scope for now.
- TutorPoint should be application-agnostic, aiming to help with different desktop applications rather than requiring an app-specific integration for each one.
- Local documentation and RAG are not initial requirements; they can be considered later.

## UI presentation

- TutorPoint should appear as a small, minimalist overlay that stays out of the user's way and reduces friction between the user and their goal.
- A clean, minimal, liquid-glass-inspired look is a goal for the MVP; exact visual details can be refined later.
- The floating window can be moved and resized, follows normal Windows stacking behavior (it may be above or behind other apps), and restores its last size and position when reopened. On first launch, it opens centered on the primary display.

## AI service and responsiveness

- The MVP will use a cloud AI service; local inference is not required because many users' machines may not be powerful enough.
- Model quality matters, with minimizing hallucinations a top priority.
- Reasonable responsiveness matters, but dedicated latency optimization can follow the MVP if testing shows it is needed.
- Initial development will likely use the OpenAI API with GPT-6 Luna, funded with prepaid credits. Evaluate Luna on TutorPoint tasks and move to a more capable model only if it does not meet the quality bar; avoid unnecessarily powerful or expensive models.
- Selecting a screen region to emphasize is a core capability, not a nice-to-have.

## API access model

- Start with bring-your-own-key (BYOK), so the developer can test TutorPoint using the same kind of setup as a user.
- The final product should offer both BYOK and an option to use API access provided by TutorPoint.
- BYOK fits the project's open-source-oriented ethos; this does not by itself settle whether the project will be open source or its license.

## Interaction modes

- Voice input and/or output could be valuable in the final product, but are not required for the MVP and should be deferred.

## Low-friction task understanding

- TutorPoint should infer the user's relative experience from both their question and the screen, then adapt the guidance accordingly.
- TutorPoint should infer which software the user is using from the prompt and screen rather than requiring the user to identify it up front.
- If the request or context is unclear or ambiguous, TutorPoint should clarify with the user before guiding them. If the request is clear, it can begin without unnecessary questions; the agent decides when clarification is needed.

## Screen awareness

- TutorPoint should be able to see the full screen.
- The user can also click and drag to select a screen region to emphasize, similar to a snipping tool. Each completed selection attaches a new full screenshot, with the selected region marked, to the prompt draft. Users can attach multiple numbered screenshots. Capture only enabled monitors, and exclude TutorPoint itself from the image.
- The user should always have an option to ask TutorPoint to verify the screen and update its instructions if needed.
- Screen checks are event-driven, not continuous. Users can request verification, and the agent can decide when screen context is useful, including at the start of a task or after **Done**. With automatic capture enabled (the default), the agent can capture without asking; when disabled, it may request the user's permission to capture. Signal automatic captures discreetly with a soft, feathered white flash at the screen edges.
- Guidance steps should be sized around useful checkpoints: substantial enough to justify a screen check, but not so broad that the user gets lost.
- Save screen checks in project history so users can revisit previous application states. Keep manually selected prompt attachments in the draft until submission, then show them with the submitted prompt.
- A manually requested screen check supersedes the earlier current checkpoint for the guidance state, since it reflects a more recent screen state. Earlier screenshots remain visible in expandable project history.
- Deleting a project should remove its retained screen captures and project content.

## Visual callouts

- Users can toggle visual callouts on or off.
- When enabled, TutorPoint may point out or highlight a control in the target application to help the user locate it; TutorPoint still does not interact with the app.
- Callouts should be used judiciously and only when they help locate a control. Text instructions must remain clear without callouts.
- Beyond optional callouts, no additional accessibility accommodations are MVP requirements at this stage.

## Adaptive guidance

- TutorPoint should be flexible rather than rigidly following its initial route. It can revise the guidance whenever screen evidence or user input indicates a change is needed.
- Users can interact with TutorPoint at any point, including in the middle of a step. Their interaction may be a question that TutorPoint answers, or a request to pivot that changes the remaining plan.
- After answering a side question, TutorPoint should leave it to the user to decide when to return to the current guidance; it should not automatically resume or advance.
- If a step does not work as expected, TutorPoint should use the user's feedback and available screen context to diagnose the situation and adapt the plan.
- When it changes direction, TutorPoint should briefly explain what changed so the user can follow the reasoning and learn, without being condescending.

## Session navigation and progress

- Users proceed at their own pace; TutorPoint should not automatically advance just because they click a control mentioned in an instruction.
- The user can select **Done** to confirm they have completed the current step and move forward in the guidance.
- Users can navigate backward and forward through guidance steps with arrow buttons. Moving between already-presented steps should not necessarily trigger a screen check or another agent turn.

## Projects and task lifecycle

- TutorPoint organizes ongoing work into **projects**, rather than treating each conversation as a disposable chat. A project is equivalent to a chat or agent session: its context is preserved, and can be automatically compacted when it grows too large.
- Users can switch between projects, and a project may involve multiple applications. A blank prompt is not yet a project; the first prompt creates a project when the agent begins streaming a response, even if that response is later interrupted. Users can navigate elsewhere while a response is generating. New Project opens the blank prompt.
- The Projects list is searchable by title and shows each project's title and the date of its last user prompt, with the latest prompt first. Each item offers rename and delete actions. Duplicate project titles are allowed; renames are trimmed, and an empty name leaves the existing title unchanged.
- Use the first prompt as the initial project title, truncated to one line in the Projects list. Generate a title once after the first agent turn completes; users may rename the project, and a generated title must not overwrite their rename. If title generation fails or is unavailable, retain the prompt-based title.
- Autosave prompt drafts across project switches and restarts, including one draft for the blank prompt. Sending that draft consumes it; the next New Project screen starts empty. Reopen the last active project on launch, or show the blank prompt when there is none.
- Project deletion is permanent and requires a short confirmation naming the project. After deleting the active project, show the blank prompt instead of automatically opening another project, restoring any separately preserved blank-screen draft.
- Notify the user if project data cannot be read or saved.
- When the user is working in the same application, they should generally stay in the same project even when moving to a different item or task (for example, editing another image in Photoshop).
- If TutorPoint detects that the user has moved to something completely different, it should ask whether they want to start a new project with fresh context. If not, it should continue helping in the current project.
- Initially, the regular agent decides whether a context shift warrants suggesting a new project. A specialized decision model (for example, a JEV-style approach) may be considered later, but is not an initial requirement.
- After the user marks the final step done, TutorPoint shows a completed state with a checkmark and leaves the prompt input available in the same project. No additional confirmation or response is required.
- The user may add a request in the context of what they have already worked through. TutorPoint can answer directly or generate additional steps as appropriate.
- Reviewing earlier guidance does not change completion status. If additional steps are added, the task becomes incomplete until those steps are finished; previous guidance and project history remain available.

## MVP success criteria

- TutorPoint can walk a user through a task step by step.
- Users can ask questions or request a pivot at any point, and TutorPoint can answer or adapt the remaining plan appropriately.
- The UI is clean and minimal, with a liquid-glass-inspired visual direction.
- Dedicated speed optimization is not a primary MVP goal; it can be prioritized after MVP if needed.

