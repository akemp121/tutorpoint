import { makeUserItem, type Answer, type ContextItem } from "./aiConversation";
import { recordScreenCheck, selectSubmittedScreenCapture, type Project, type ProjectPrompt, type ProjectState } from "./projectStore";
import { applyTutoring, emptyTutoring, reviseTutoring } from "./tutoring";

export function replaceProject(state: ProjectState, id: string, change: (project: Project) => Project): ProjectState {
  if (!state.projects.some(project => project.id === id)) return state;
  return { ...state, projects: state.projects.map(project => project.id === id ? change(project) : project) };
}

export function setComposer(state: ProjectState, id: string | null, change: (prompt: ProjectPrompt) => ProjectPrompt): ProjectState {
  if (id === null) {
    const prompt = change({ text: state.blankDraft, attachments: state.blankDraftAttachments, submittedAt: "" });
    return { ...state, blankDraft: prompt.text, blankDraftAttachments: prompt.attachments };
  }
  const pending = state.pendingFirst?.find(entry => entry.id === id);
  if (pending) {
    if (pending.status !== "failed") return state;
    const prompt = { ...change(pending.prompt) };
    if (prompt.screenCheckCaptureId && !prompt.attachments?.some(item => item.id === prompt.screenCheckCaptureId)) {
      delete prompt.screenCheckCaptureId;
    }
    return { ...state, pendingFirst: state.pendingFirst?.map(entry => entry.id === id ? { ...entry, prompt } : entry) };
  }
  return replaceProject(state, id, project => {
    if (project.prompts[project.prompts.length - 1]?.response?.status === "streaming") return project;
    const prompt = change({ text: project.draft, attachments: project.draftAttachments, submittedAt: "" });
    return { ...project, draft: prompt.text, draftAttachments: prompt.attachments,
      draftStepId: prompt.text.trim() ? project.draftStepId : undefined };
  });
}

export function beginTurn(state: ProjectState, sourceId: string | null, id: string, prompt: ProjectPrompt): ProjectState {
  if (state.projects.some(project => project.id === id)) return replaceProject(state, id, project => ({ ...project,
    draft: "", draftAttachments: [], draftStepId: undefined, prompts: [...project.prompts, { ...prompt, stepId: prompt.stepId ?? (prompt.screenCheck ? undefined : project.draftStepId), response: { status: "streaming", text: "" } }],
  }));
  return { ...state, activeProjectId: state.activeProjectId === sourceId ? id : state.activeProjectId,
    ...(sourceId === null ? { blankDraft: "", blankDraftAttachments: [] } : {}),
    pendingFirst: [...(state.pendingFirst ?? []).filter(entry => entry.id !== id), { id, prompt, status: "pending" }],
  };
}

export function recordTurnEvidence(project: Project, prompt: ProjectPrompt) {
  if (!project.tutoring) return project;
  const next = { ...project };
  const checkpoint = prompt.attachments?.find(attachment => attachment.id === prompt.screenCheckCaptureId);
  if (checkpoint) recordScreenCheck(next, checkpoint);
  selectSubmittedScreenCapture(next, prompt);
  return next;
}

export function updateTurn(state: ProjectState, id: string, text: string, outcome?: { answer: Answer; model: string } | { error: string }, outputStarted = false): ProjectState {
  const entry = state.pendingFirst?.find(item => item.id === id && item.status === "pending");
  if (entry) {
    if (outcome && "error" in outcome) {
      return { ...state, pendingFirst: state.pendingFirst?.map(item => item.id === id ? { ...item, status: "failed", error: outcome.error } : item) };
    }
    if (!text && !outputStarted) return state;
    return { ...state, pendingFirst: state.pendingFirst?.filter(item => item.id !== id), projects: [...state.projects, recordTurnEvidence({
      id, name: entry.prompt.text.trim(), titleState: "prompt", tutoring: emptyTutoring(), prompts: [{ ...entry.prompt, response: {
        status: "streaming", text,
      } }], draft: "", draftAttachments: [],
    }, entry.prompt)] };
  }
  return replaceProject(state, id, project => {
    const prompt = project.prompts[project.prompts.length - 1];
    if (prompt.response?.status !== "streaming") return project;
    if (!outcome && prompt.response.text === text) return project;
    const directive = outcome && "answer" in outcome ? outcome.answer.tutoring : undefined;
    let tutoring = project.tutoring;
    let correctionMessage = "";
    if (directive && tutoring) {
      try {
        if (directive.kind === "revise" || directive.kind === "pivot") {
          tutoring = reviseTutoring(tutoring, { overview: directive.kind === "pivot" ? directive.overview : directive.explanation, steps: directive.steps }, project.prompts.length - 1, !project.pendingPostDoneCheck);
        } else {
          tutoring = applyTutoring(tutoring, directive, project.prompts.length - 1);
        }
        if (directive.kind === "correct") correctionMessage = "Updated how the steps are grouped. Your progress is unchanged.";
      } catch (error) {
        if (directive.kind !== "correct") throw error;
        correctionMessage = "I can’t regroup those steps without risking your progress. The existing plans are unchanged.";
      }
    }
    const response = !outcome ? { status: "streaming" as const, text } : "answer" in outcome ? {
      status: "complete" as const, text: [correctionMessage, outcome.answer.text].filter(Boolean).join("\n\n"), citations: outcome.answer.citations,
    } : { status: "interrupted" as const, text, error: outcome.error };
    return { ...project,
      ...(tutoring !== project.tutoring ? { tutoring } : {}),
      ...(outcome && "answer" in outcome ? { context: { model: outcome.model, items: outcome.answer.context, inputTokens: outcome.answer.inputTokens } } : {}),
      ...(response.status === "interrupted" && !prompt.screenCheck ? { draft: prompt.text, draftAttachments: prompt.attachments, draftStepId: prompt.stepId } : {}),
      prompts: [...project.prompts.slice(0, -1), { ...prompt, response }],
    };
  });
}

export function contextFor(project: Project | undefined, model: string): { items: ContextItem[]; inputTokens?: number } {
  const saved = project?.context;
  if (saved && (saved.model === model || saved.items.some(item => item.type === "compaction"))) return saved;
  const items: ContextItem[] = [];
  for (const prompt of project?.prompts ?? []) {
    if (prompt.redirectedToFreshProject || (prompt.response && prompt.response.status !== "complete")) continue;
    items.push(makeUserItem(prompt.text, prompt.attachments ?? []));
    if (prompt.response?.text) items.push({ role: "assistant", content: prompt.response.text });
  }
  return { items };
}