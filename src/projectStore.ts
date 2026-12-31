import type { CaptureAttachment } from "./capture";

export interface ProjectPrompt {
  text: string;
  submittedAt: string;
  attachments?: CaptureAttachment[];
}

export interface Project {
  id: string;
  name: string;
  prompts: ProjectPrompt[];
  draft: string;
  draftAttachments?: CaptureAttachment[];
}

export interface ProjectState {
  projects: Project[];
  activeProjectId: string | null;
  blankDraft: string;
  blankDraftAttachments?: CaptureAttachment[];
}

/** Storage operations may be asynchronous, as with the native application-data backend. */
export interface ProjectStorage {
  getItem(key: string): string | null | Promise<string | null>;
  setItem(key: string, value: string): void | Promise<void>;
}

const STORAGE_KEY = "tutorpoint.projects.v1";
const emptyState = (): ProjectState => ({ projects: [], activeProjectId: null, blankDraft: "" });
const copy = (state: ProjectState): ProjectState => JSON.parse(JSON.stringify(state));

function parseState(raw: string): ProjectState {
  const value: unknown = JSON.parse(raw);
  if (!value || typeof value !== "object") throw new Error("Invalid project data");
  const state = value as ProjectState;
  if (!Array.isArray(state.projects) || typeof state.blankDraft !== "string" ||
      !(state.activeProjectId === null || typeof state.activeProjectId === "string")) {
    throw new Error("Invalid project data");
  }
  const ids = new Set<string>();
  for (const project of state.projects) {
    if (!project || typeof project.id !== "string" || !project.id || ids.has(project.id) ||
        typeof project.name !== "string" || typeof project.draft !== "string" ||
        !Array.isArray(project.prompts) || project.prompts.length === 0 ||
        !project.prompts.every((prompt) => prompt && typeof prompt.text === "string" &&
          typeof prompt.submittedAt === "string" && Number.isFinite(Date.parse(prompt.submittedAt)))) {
      throw new Error("Invalid project data");
    }
    ids.add(project.id);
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
