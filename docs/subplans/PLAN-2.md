# PLAN-2: Persistent projects and context continuity

The original milestone is complete; the user verified the planned behavior on Windows.

1. [x] Define the minimal project data needed now, including identity, editable name, submitted prompts, and prompt drafts. A project is a conversation and exists only once the user sends its first prompt; a blank starting screen is not a project. Decide how future conversation, guidance, and capture data will be associated with a project without implementing those later milestones here.
2. [x] Implement durable project storage in TutorPoint's per-user Windows application-data directory and recovery on app launch. Start on the blank prompt when there is no active project and restore the last active project on reopening. Notify the user if project data cannot be read or saved; avoid silently overwriting unreadable data. Decide the storage format before implementation.
3. [x] Enable project creation, renaming, and switching in the existing compact overlay. New Project opens the blank-prompt screen, rather than immediately creating a listed project. Sending the first prompt creates a real local project and saves and displays that prompt as a plain conversation entry; defer additional prompt submission until AI is connected. Use the lowest available numbered fallback name (such as Project 1 or Project 2), reusing numbers after deletion or rename, until AI-generated titles are available. Autosave project-specific drafts and preserve them across switches and restarts; preserve one blank-screen draft across switches and restarts, including when New Project is selected again. Sending that draft consumes it, so the next New Project screen starts empty. Do not add placeholder AI-availability messages or other unnecessary interim guardrails.
4. [x] Make Projects open a list searchable by title without case sensitivity, showing each project's title and date of last user prompt, ordered by latest prompt first. Allow duplicate titles and distinguish projects by internal ID. Trim surrounding whitespace on rename and retain the existing name if the result is empty. Put rename and delete actions in a three-dot menu at the right of each item.
5. [x] Establish a project-scoped context continuity boundary for later AI integration. Verify that data stays with its project and cannot leak into another; defer actual model requests and automatic context compaction to their appropriate later milestones.
6. [x] Implement permanent project deletion with a short confirmation naming the project and warning that deletion is permanent. After deleting the active project, show the blank prompt rather than automatically opening another existing project or creating a listed project; restore any separately preserved blank-screen draft. Ensure project-owned content is removed; coordinate retained capture cleanup with milestone 3 when captures exist.
7. [x] Test creation, switching, persistence, deletion, empty and failure states, and isolation between projects; run the relevant frontend/native checks and verify the interaction on Windows.

## Fixes and improvements

- [x] Send a prompt with Enter; Shift+Enter inserts a newline.
- [x] Show the pointer cursor over enabled clickable items.
- [x] Close a project's three-dot overflow menu when clicking away.
- [x] Replace the Back button with a left-arrow button to the left of the Projects heading.

Future AI integration should generate a project title from the first prompt once, after it is sent; it should not regenerate the title later. The user can rename the project afterward. This milestone uses numbered names in place of AI-generated titles.

Later milestones own screen capture and checkpoints (3), AI integration (4), tutoring and compaction behavior as needed (5), and context-shift suggestions (6). Their eventual data should remain project-scoped; this milestone does not need to simulate those features.
