import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { getCurrentWindow } from "@tauri-apps/api/window";
import "./style.css";
import { startHeaderDrag } from "./header-drag";
import { createCloseFlush } from "./closeFlush";

import { invoke } from "@tauri-apps/api/core";
import { createProjectStore, type Project, type ProjectState } from "./projectStore";

export interface ProjectPersistence {
  load(): Promise<ProjectState>;
  save(state: ProjectState): Promise<void>;
}

const persistence = createProjectStore({
  getItem: () => invoke<string | null>("read_projects"),
  setItem: (_key, value) => invoke<void>("write_projects", { value }),
});
const appWindow = getCurrentWindow();
const edges = ["North", "NorthEast", "East", "SouthEast", "South", "SouthWest", "West", "NorthWest"] as const;

export function ProjectApp({ persistence }: { persistence: ProjectPersistence }) {
  const [state, setState] = useState<ProjectState | null>(null);
  const [error, setError] = useState("");
  const [view, setView] = useState<"prompt" | "projects">("prompt");
  const [search, setSearch] = useState("");
  const [menu, setMenu] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [deleting, setDeleting] = useState<string | null>(null);
  const stateRef = useRef<ProjectState | null>(null);
  const [closeReady, setCloseReady] = useState(false);
  const [closing, setClosing] = useState(false);
  const flush = useRef(createCloseFlush<ProjectState>(state => persistence.save(state),
    () => setError("Project data could not be saved. Your changes remain open; check storage and try closing again."),
    () => setError(""))).current;

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    appWindow.onCloseRequested(event => {
      event.preventDefault();
      if (flush.isClosing()) return;
      setClosing(true);
      void flush.close(() => appWindow.destroy()).finally(() => setClosing(false));
    }).then(remove => {
      if (disposed) remove();
      else { unlisten = remove; setCloseReady(true); }
    }, () => setError("Close protection could not be enabled."));
    return () => { disposed = true; unlisten?.(); };
  }, [flush]);

  useEffect(() => {
    if (!menu) return;
    function dismiss(event: PointerEvent) {
      if (!(event.target instanceof Element) || !event.target.closest(".project-actions")) setMenu(null);
    }
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [menu]);

  useEffect(() => {
    let mounted = true;
    persistence.load().then(data => { if (mounted) { stateRef.current = data; setState(data); } }, () => { if (mounted) setError("Project data could not be read. Your saved data has not been changed."); });
    return () => { mounted = false; };
  }, [persistence]);

  function update(change: (previous: ProjectState) => ProjectState) {
    if (!stateRef.current || flush.isClosing()) return;
    const next = change(stateRef.current);
    stateRef.current = next;
    setState(next);
    flush.update(next);
  }
  const active = state?.projects.find(project => project.id === state.activeProjectId);
  const draft = active ? active.draft : state?.blankDraft ?? "";
  function setDraft(value: string) {
    update(previous => previous.activeProjectId
      ? { ...previous, projects: previous.projects.map(project => project.id === previous.activeProjectId ? { ...project, draft: value } : project) }
      : { ...previous, blankDraft: value });
  }
  function send() {
    if (!state || active || !state.blankDraft.trim()) return;
    update(previous => {
      const used = new Set(previous.projects.map(project => project.name));
      let number = 1;
      while (used.has(`Project ${number}`)) number++;
      const project: Project = { id: crypto.randomUUID(), name: `Project ${number}`, prompts: [{ text: previous.blankDraft, submittedAt: new Date().toISOString() }], draft: "" };
      return { ...previous, projects: [...previous.projects, project], activeProjectId: project.id, blankDraft: "" };
    });
  }
  const listed = [...(state?.projects ?? [])].filter(project => project.name.toLowerCase().includes(search.toLowerCase())).sort((a, b) => b.prompts[b.prompts.length - 1].submittedAt.localeCompare(a.prompts[a.prompts.length - 1].submittedAt));
  const deleteProject = state?.projects.find(project => project.id === deleting);

  return <main className="glass" inert={closing}>
    {edges.map(edge => <div key={edge} className={`resize resize-${edge}`} onMouseDown={event => { if (event.button === 0) void appWindow.startResizeDragging(edge); }} />)}
    <header className="titlebar" onMouseDown={event => startHeaderDrag(event, () => void appWindow.startDragging())}><span>TutorPoint</span><div className="window-controls"><button aria-label="Minimize" onClick={() => void appWindow.minimize()}>−</button><button aria-label="Close" disabled={!closeReady} onClick={() => void appWindow.close()}>×</button></div></header>
    {error && <div className="project-error" role="alert">{error}</div>}
    {view === "projects" ? <section className="project-list" aria-label="Projects">
      <div className="project-heading"><button aria-label="Back" onClick={() => { setView("prompt"); setMenu(null); }}>←</button><h1>Projects</h1></div>
      <input aria-label="Search projects" placeholder="Search projects" value={search} onChange={event => setSearch(event.target.value)} />
      <div className="project-items">
        {listed.length === 0 && <p>{state?.projects.length ? "No matching projects" : "No projects yet"}</p>}
        {listed.map(project => <div className="project-item" key={project.id}>
          {renaming === project.id ? <form onSubmit={event => { event.preventDefault(); const trimmed = name.trim(); if (trimmed) update(previous => ({ ...previous, projects: previous.projects.map(item => item.id === project.id ? { ...item, name: trimmed } : item) })); setRenaming(null); }}><input aria-label={`Rename ${project.name}`} value={name} onChange={event => setName(event.target.value)} autoFocus /><button type="submit">Save</button><button type="button" onClick={() => setRenaming(null)}>Cancel</button></form> : <button className="project-open" onClick={() => { update(previous => ({ ...previous, activeProjectId: project.id })); setView("prompt"); setMenu(null); }}><strong>{project.name}</strong><span>{new Date(project.prompts[project.prompts.length - 1].submittedAt).toLocaleDateString()}</span></button>}
          <div className="project-actions"><button aria-label={`Actions for ${project.name}`} aria-expanded={menu === project.id} onClick={() => setMenu(menu === project.id ? null : project.id)}>⋯</button>{menu === project.id && <div className="project-menu"><button onClick={() => { setName(project.name); setRenaming(project.id); setMenu(null); }}>Rename</button><button onClick={() => { setDeleting(project.id); setMenu(null); }}>Delete</button></div>}</div>
        </div>)}
      </div>
    </section> : <>
      <h1>{active ? active.name : "What do you need help with?"}</h1>
      {active && <div className="conversation" aria-label="Conversation">{active.prompts.map((prompt, index) => <p key={index}>{prompt.text}</p>)}</div>}
      <section className="prompt" aria-label="Task prompt">
        <textarea aria-label="Describe your task" placeholder="Describe what you'd like to do..." value={draft} disabled={!state} onChange={event => setDraft(event.target.value)} onKeyDown={event => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); send(); } }} />
        <button className="send" aria-label="Send task" disabled={!state || !!active || !draft.trim()} onClick={send}>→</button>
      </section>
      <section className="guidance" aria-label="Guidance"><span>Guidance will appear here</span><div className="steps" aria-label="Step controls"><button disabled aria-label="Previous step">←</button><button disabled aria-label="Next step">→</button><button disabled>Done</button></div></section>
    </>}
    <nav className="footer" aria-label="Projects and settings"><button disabled={!state} onClick={() => { setView("projects"); setMenu(null); }}>▱ &nbsp; Projects</button><button disabled>⚙ &nbsp; Settings</button><button disabled={!state} onClick={() => { update(previous => ({ ...previous, activeProjectId: null })); setView("prompt"); setMenu(null); }}>＋ &nbsp; New Project</button></nav>
    {deleteProject && <div className="dialog-backdrop"><div className="dialog" role="dialog" aria-modal="true" aria-labelledby="delete-title"><h2 id="delete-title">Delete {deleteProject.name}?</h2><p>This deletion is permanent.</p><div><button onClick={() => setDeleting(null)}>Cancel</button><button onClick={() => { update(previous => ({ ...previous, projects: previous.projects.filter(project => project.id !== deleteProject.id), activeProjectId: previous.activeProjectId === deleteProject.id ? null : previous.activeProjectId })); if (state?.activeProjectId === deleteProject.id) setView("prompt"); setDeleting(null); }}>Delete</button></div></div></div>}
  </main>;
}

createRoot(document.getElementById("root")!).render(<React.StrictMode><ProjectApp persistence={persistence} /></React.StrictMode>);
