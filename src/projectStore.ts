import type { CaptureAttachment } from "./capture";
import { validTutoring, type TutoringState } from "./tutoring";

export interface AiCitation { url: string; title: string; startIndex?: number; endIndex?: number }
export interface AiResponse {
  status: "streaming" | "complete" | "interrupted";
  text: string;
  citations?: AiCitation[];
  error?: string;
}
export interface AiContext {
  model: string;
  items: Record<string, unknown>[];
  inputTokens?: number;
}
export interface PendingFirst {
  id: string;
  status: "pending" | "failed";
  prompt: ProjectPrompt;
  error?: string;
}

export interface ProjectPrompt {
  text: string;
  submittedAt: string;
  attachments?: CaptureAttachment[];
  /** Guidance viewed when this follow-up was submitted; project-scoped stable identity. */
  stepId?: string;
  /** Synthetic screen-check turns must not replace an unrelated draft on recovery. */
  screenCheck?: boolean;
  screenCheckPhase?: "manual" | "post_done" | "user_request" | "agent";
  screenCheckStepId?: string;
  /** Automatic/user-authorized capture belonging to this turn, including first-turn promotion. */
  screenCheckCaptureId?: string;
  /** Retained source of a request redirected before it was answered. */
  redirectedToFreshProject?: boolean;
  response?: AiResponse;
}

export interface Project {
  id: string;
  name: string;
  prompts: ProjectPrompt[];
  draft: string;
  /** Association restored with an interrupted follow-up draft. */
  draftStepId?: string;
  tutoring?: TutoringState;
  draftAttachments?: CaptureAttachment[];
  context?: AiContext;
  titleState?: "prompt" | "attempted" | "renamed";
  /** Standalone screen checks, retained independently of prompt attachments. */
  screenChecks?: CaptureAttachment[];
  /** ID of the most recently selected screen evidence, not a freshness guarantee. */
  latestScreenCaptureId?: string;
  pendingPostDoneCheck?: boolean;
  postDoneCheckInterrupted?: boolean;
  declinedProjectShifts?: string[];
}

export interface ProjectState {
  projects: Project[];
  activeProjectId: string | null;
  blankDraft: string;
  blankDraftAttachments?: CaptureAttachment[];
  pendingFirst?: PendingFirst[];
}

/** Storage operations may be asynchronous, as with the native application-data backend. */
export interface ProjectStorage {
  getItem(key: string): string | null | Promise<string | null>;
  setItem(key: string, value: string): void | Promise<void>;
}

const STORAGE_KEY = "tutorpoint.projects.v1";
const emptyState = (): ProjectState => ({ projects: [], activeProjectId: null, blankDraft: "" });
const copy = (state: ProjectState): ProjectState => JSON.parse(JSON.stringify(state));

function validAttachments(attachments: CaptureAttachment[] | undefined): boolean {
  return attachments === undefined || (Array.isArray(attachments) && attachments.every(attachment => {
    if (!attachment || typeof attachment.id !== "string" || !attachment.id || !Number.isSafeInteger(attachment.capturedAt) ||
        !Number.isSafeInteger(attachment.width) || attachment.width <= 0 || !Number.isSafeInteger(attachment.height) || attachment.height <= 0) return false;
    const region = attachment.region;
    return region === null || (!!region && [region.x, region.y, region.width, region.height].every(Number.isSafeInteger) &&
      region.x >= 0 && region.y >= 0 && region.width > 0 && region.height > 0 &&
      region.x + region.width <= attachment.width && region.y + region.height <= attachment.height);
  }));
}

function validPrompt(prompt: ProjectPrompt): boolean {
  if (!prompt || typeof prompt.text !== "string" || !validAttachments(prompt.attachments) ||
      (prompt.stepId !== undefined && (typeof prompt.stepId !== "string" || !prompt.stepId)) ||
      (prompt.screenCheck !== undefined && typeof prompt.screenCheck !== "boolean") ||
      (prompt.screenCheckPhase !== undefined && !["manual", "post_done", "user_request", "agent"].includes(prompt.screenCheckPhase)) ||
      (prompt.screenCheckStepId !== undefined && (typeof prompt.screenCheckStepId !== "string" || !prompt.screenCheckStepId)) ||
      (prompt.redirectedToFreshProject !== undefined && typeof prompt.redirectedToFreshProject !== "boolean") ||
      (prompt.screenCheckCaptureId !== undefined && !prompt.attachments?.some(item => item.id === prompt.screenCheckCaptureId)) ||
      typeof prompt.submittedAt !== "string" || !Number.isFinite(Date.parse(prompt.submittedAt))) return false;
  const response = prompt.response;
  return response === undefined || (!!response && ["streaming", "complete", "interrupted"].includes(response.status) &&
    typeof response.text === "string" && (response.error === undefined || typeof response.error === "string") &&
    (response.citations === undefined || (Array.isArray(response.citations) && response.citations.every(c => c &&
      typeof c.url === "string" && typeof c.title === "string" &&
      [c.startIndex, c.endIndex].every(index => index === undefined || (Number.isSafeInteger(index) && index >= 0))))));
}

/** Retain a standalone check and select it as the current historical evidence. */
export function recordScreenCheck(project: Project, capture: CaptureAttachment): void {
  if (!project.screenChecks?.some(item => item.id === capture.id)) project.screenChecks = [...(project.screenChecks ?? []), capture];
  project.latestScreenCaptureId = capture.id;
}

/** Select the newest capture in a submitted prompt; ties retain attachment order. */
export function selectSubmittedScreenCapture(project: Project, prompt: ProjectPrompt): void {
  const latest = prompt.attachments?.reduce<CaptureAttachment | undefined>(
    (selected, capture) => !selected || capture.capturedAt > selected.capturedAt ? capture : selected, undefined,
  );
  if (latest) project.latestScreenCaptureId = latest.id;
}

/** Resolve only retained evidence; an absent pointer on legacy projects stays absent. */
export function latestScreenCapture(project: Project): CaptureAttachment | undefined {
  if (!project.latestScreenCaptureId) return undefined;
  return [...(project.screenChecks ?? []), ...project.prompts.flatMap(prompt => prompt.attachments ?? [])]
    .find(capture => capture.id === project.latestScreenCaptureId);
}

/** A desktop restart never incurs an automatic replay or discards a recoverable draft. */
export function recoverInterrupted(state: ProjectState): ProjectState {
  const error = "TutorPoint closed before the response finished. You can edit and send again.";
  let changed = false;
  const projects = state.projects.map(project => {
    let recovered = project;
    if (project.pendingPostDoneCheck) {
      changed = true;
      recovered = { ...recovered, pendingPostDoneCheck: false, postDoneCheckInterrupted: true };
    }
    const prompt = project.prompts[project.prompts.length - 1];
    const response = prompt?.response;
    if (!prompt || response?.status !== "streaming") return recovered;
    changed = true;
    return { ...recovered, ...(prompt.screenCheck ? {} : { draft: prompt.text, draftAttachments: prompt.attachments ?? [], draftStepId: prompt.stepId }), prompts: [
      ...project.prompts.slice(0, -1), { ...prompt, response: { ...response, status: "interrupted" as const, error } },
    ] };
  });
  const pendingFirst = state.pendingFirst?.map(entry => {
    if (entry.status !== "pending") return entry;
    changed = true;
    return { ...entry, status: "failed" as const, error };
  });
  return changed ? { ...state, projects, pendingFirst } : state;
}

function parseState(raw: string): ProjectState {
  const value: unknown = JSON.parse(raw);
  if (!value || typeof value !== "object") throw new Error("Invalid project data");
  const state = value as ProjectState;
  if (!Array.isArray(state.projects) || typeof state.blankDraft !== "string" || !validAttachments(state.blankDraftAttachments) ||
      !(state.activeProjectId === null || typeof state.activeProjectId === "string")) {
    throw new Error("Invalid project data");
  }
  const ids = new Set<string>();
  for (const project of state.projects) {
    if (!project || typeof project.id !== "string" || !project.id || ids.has(project.id) ||
        typeof project.name !== "string" || typeof project.draft !== "string" ||
        (project.draftStepId !== undefined && (typeof project.draftStepId !== "string" || !project.draftStepId)) ||
        !validAttachments(project.draftAttachments) || !validAttachments(project.screenChecks) ||
        (project.declinedProjectShifts !== undefined && (!Array.isArray(project.declinedProjectShifts) || project.declinedProjectShifts.length > 12 || !project.declinedProjectShifts.every(value => typeof value === "string" && value.length <= 1000))) ||
        !Array.isArray(project.prompts) || project.prompts.length === 0 || !project.prompts.every(validPrompt) ||
        (project.latestScreenCaptureId !== undefined && (typeof project.latestScreenCaptureId !== "string" || !project.latestScreenCaptureId || !latestScreenCapture(project))) ||
        (project.pendingPostDoneCheck !== undefined && typeof project.pendingPostDoneCheck !== "boolean") ||
        (project.postDoneCheckInterrupted !== undefined && typeof project.postDoneCheckInterrupted !== "boolean") ||
        (project.tutoring !== undefined && !validTutoring(project.tutoring, project.prompts.length)) ||
        project.prompts.slice(0, -1).some(prompt => prompt.response?.status === "streaming") ||
        (project.titleState !== undefined && !["prompt", "attempted", "renamed"].includes(project.titleState)) ||
        (project.context !== undefined && (!project.context || typeof project.context.model !== "string" ||
          !Array.isArray(project.context.items) || !project.context.items.every(item => !!item && typeof item === "object" && !Array.isArray(item)) ||
          (project.context.inputTokens !== undefined && (!Number.isSafeInteger(project.context.inputTokens) || project.context.inputTokens < 0))))) {
      throw new Error("Invalid project data");
    }
    ids.add(project.id);
  }
  if (state.pendingFirst !== undefined) {
    if (!Array.isArray(state.pendingFirst)) throw new Error("Invalid pending requests");
    for (const entry of state.pendingFirst) {
      if (!entry || typeof entry.id !== "string" || !entry.id || ids.has(entry.id) ||
          !["pending", "failed"].includes(entry.status) || !validPrompt(entry.prompt) || entry.prompt.response ||
          (entry.error !== undefined && typeof entry.error !== "string")) throw new Error("Invalid pending request");
      ids.add(entry.id);
    }
  }
  if (state.activeProjectId !== null && !ids.has(state.activeProjectId)) throw new Error("Invalid active project");
  return state;
}

/** A single store instance serializes autosaves; rejected reads never overwrite stored data. */
export function createProjectStore(storage: ProjectStorage) {
  let queue: Promise<unknown> = Promise.resolve();
  const run = <T>(operation: () => T | Promise<T>): Promise<T> => {
    const result = queue.then(operation);
    queue = result.catch(() => undefined);
    return result;
  };
  const read = async (): Promise<ProjectState> => {
    const raw = await storage.getItem(STORAGE_KEY);
    return raw === null ? emptyState() : parseState(raw);
  };
  const update = (change: (state: ProjectState) => void): Promise<ProjectState> => run(async () => {
    const state = await read();
    change(state);
    await storage.setItem(STORAGE_KEY, JSON.stringify(state));
    return copy(state);
  });
  const find = (state: ProjectState, id: string): Project => {
    const project = state.projects.find((entry) => entry.id === id);
    if (!project) throw new Error("Project not found");
    return project;
  };
  return {
    load: (): Promise<ProjectState> => run(async () => copy(await read())),
    save: (state: ProjectState): Promise<void> => {
      const snapshot = JSON.stringify(state);
      return run(async () => {
        await read(); // Never replace data that cannot be read or validated.
        parseState(snapshot);
        await storage.setItem(STORAGE_KEY, snapshot);
      });
    },
    openBlank: (): Promise<ProjectState> => update((state) => { state.activeProjectId = null; }),
    selectProject: (id: string): Promise<ProjectState> => update((state) => {
      find(state, id);
      state.activeProjectId = id;
    }),
    saveBlankDraft: (draft: string): Promise<ProjectState> => update((state) => { state.blankDraft = draft; }),
    saveProjectDraft: (id: string, draft: string): Promise<ProjectState> => update((state) => { find(state, id).draft = draft; }),
    createProject: (prompt: string): Promise<ProjectState> => update((state) => {
      if (!prompt.trim()) throw new Error("Prompt cannot be empty");
      const names = new Set(state.projects.map((project) => project.name));
      let number = 1;
      while (names.has(`Project ${number}`)) number++;
      const project: Project = {
        id: crypto.randomUUID(), name: `Project ${number}`,
        prompts: [{ text: prompt, submittedAt: new Date().toISOString(), attachments: state.blankDraftAttachments ?? [] }], draft: "", draftAttachments: [],
      };
      selectSubmittedScreenCapture(project, project.prompts[0]);
      state.projects.push(project);
      state.activeProjectId = project.id;
      state.blankDraft = "";
      state.blankDraftAttachments = [];
    }),
    renameProject: (id: string, name: string): Promise<ProjectState> => update((state) => {
      const project = find(state, id);
      if (name.trim()) project.name = name.trim();
    }),
    deleteProject: (id: string): Promise<ProjectState> => update((state) => {
      find(state, id);
      state.projects = state.projects.filter((project) => project.id !== id);
      if (state.activeProjectId === id) state.activeProjectId = null;
    }),
  };
}
