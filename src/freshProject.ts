import type { CaptureAttachment } from "./capture";
import type { ProjectPrompt, ProjectState } from "./projectStore";

export function hasBlankDraft(state: ProjectState): boolean {
  return !!state.blankDraft || !!state.blankDraftAttachments?.length;
}

export function blankDraftMatches(current: ProjectState, previous: ProjectState): boolean {
  return current.blankDraft === previous.blankDraft &&
    JSON.stringify(current.blankDraftAttachments ?? []) === JSON.stringify(previous.blankDraftAttachments ?? []);
}

export async function copyFreshProjectAttachments(
  prompt: ProjectPrompt,
  copyCapture: (id: string) => Promise<string>,
  signal: AbortSignal,
): Promise<CaptureAttachment[]> {
  const result: CaptureAttachment[] = [];
  for (const attachment of prompt.attachments ?? []) {
    signal.throwIfAborted();
    const id = await copyCapture(attachment.id);
    signal.throwIfAborted();
    result.push({ ...attachment, id });
  }
  return result;
}

/** Do not overwrite a draft that changed while the user was deciding or images were being copied. */
export function openFreshProject(
  current: ProjectState,
  blankAtChoice: ProjectState,
  draft: { text: string; attachments: CaptureAttachment[] } | undefined,
): ProjectState {
  if (draft && !blankDraftMatches(current, blankAtChoice)) throw new Error("The New Project draft changed. Review it before replacing it.");
  return draft
    ? { ...current, activeProjectId: null, blankDraft: draft.text, blankDraftAttachments: draft.attachments }
    : { ...current, activeProjectId: null };
}
