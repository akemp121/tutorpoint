import React, { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { getCurrentWindow } from "@tauri-apps/api/window";
import "./style.css";
import { startHeaderDrag } from "./header-drag";
import { createCloseFlush } from "./closeFlush";
import { CaptureImage } from "./CaptureImages";
import { loadCaptureSettings, saveCaptureSettings, type CaptureAttachment, type CaptureMonitor, type CaptureSettings } from "./capture";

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

function ArrowIcon({ direction = "right" }: { direction?: "left" | "right" }) {
  return <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d={direction === "left" ? "M19 12H5m6-6-6 6 6 6" : "M5 12h14m-6-6 6 6-6 6"} /></svg>;
}

function CloseIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="m6 6 12 12M18 6 6 18" /></svg>;
}

export function ProjectApp({ persistence }: { persistence: ProjectPersistence }) {
  const [state, setState] = useState<ProjectState | null>(null);
  const [error, setError] = useState("");
  const [view, setView] = useState<"prompt" | "projects" | "settings">("prompt");
  const [search, setSearch] = useState("");
  const [menu, setMenu] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [deleting, setDeleting] = useState<string | null>(null);
  const stateRef = useRef<ProjectState | null>(null);
  const [closeReady, setCloseReady] = useState(false);
  const [closing, setClosing] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [settings, setSettings] = useState<CaptureSettings>(loadCaptureSettings);
  const [monitors, setMonitors] = useState<CaptureMonitor[]>([]);
  const [monitorError, setMonitorError] = useState(false);
  const [viewer, setViewer] = useState<{ attachment: CaptureAttachment; projectId: string | null } | null>(null);
  const viewerTrigger = useRef<HTMLButtonElement | null>(null);
  const viewerClose = useRef<HTMLButtonElement | null>(null);
  function openViewer(attachment: CaptureAttachment, projectId: string | null, trigger: HTMLButtonElement) {
    viewerTrigger.current = trigger;
    setViewer({ attachment, projectId });
  }
  function closeViewer() {
    setViewer(null);
    viewerTrigger.current?.focus();
  }
  useEffect(() => {
    if (!viewer) return;
    viewerClose.current?.focus();
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") { event.preventDefault(); closeViewer(); }
      if (event.key === "Tab") { event.preventDefault(); viewerClose.current?.focus(); }
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [viewer]);
  const imageError = useCallback(() => setError("A screenshot could not be read."), []);
  function setBusyState(value: boolean) { busyRef.current = value; setBusy(value); }
  async function refreshMonitors() {
    try { const result = await invoke<CaptureMonitor[]>("list_capture_monitors"); setMonitors(result); setMonitorError(false); return result; }
    catch { setMonitorError(true); setError("Monitors could not be loaded. Please try again."); return null; }
  }
  useEffect(() => { void refreshMonitors(); }, []);
  function changeSettings(next: CaptureSettings) {
    try { saveCaptureSettings(next); setSettings(next); }
    catch { setError("Capture settings could not be saved."); }
  }
  const flush = useRef(createCloseFlush<ProjectState>(state => persistence.save(state),
    () => setError("Project data could not be saved. Your changes remain open; check storage and try closing again."),
    () => setError(""))).current;

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    appWindow.onCloseRequested(event => {
      event.preventDefault();
      if (flush.isClosing() || busyRef.current) return;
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
  const attachments: CaptureAttachment[] = (active ? active.draftAttachments : state?.blankDraftAttachments) ?? [];
  async function selectRegion() {
    if (!stateRef.current || busyRef.current) return;
    setBusyState(true);
    try {
      if (!await flush.settled()) { setError("Save your changes before capturing a screenshot."); return; }
      const available = await refreshMonitors();
      if (!available) return;
      if (!available.some(monitor => !settings.disabledMonitorIds.includes(monitor.id))) { setError("No enabled monitor is available. Enable a connected monitor in Settings."); return; }
      const projectId = stateRef.current.activeProjectId;
      const attachment = await invoke<CaptureAttachment | null>("select_capture_region", { projectId, disabledMonitorIds: settings.disabledMonitorIds });
      if (!attachment) return;
      update(previous => projectId
        ? { ...previous, projects: previous.projects.map(project => project.id === projectId ? { ...project, draftAttachments: [...(project.draftAttachments ?? []), attachment] } : project) }
        : { ...previous, blankDraftAttachments: [...(previous.blankDraftAttachments ?? []), attachment] });
      if (!await flush.settled()) setError("The screenshot could not be saved. Retry saving or remove it before submitting.");
    } catch { setError("Screenshot capture failed. Existing attachments have been preserved."); }
    finally { setBusyState(false); }
  }
  async function removeAttachment(id: string) {
    const previous = stateRef.current;
    if (!previous || busyRef.current) return;
    const projectId = previous.activeProjectId;
    const next = projectId
      ? { ...previous, projects: previous.projects.map(project => project.id === projectId ? { ...project, draftAttachments: (project.draftAttachments ?? []).filter(item => item.id !== id) } : project) }
      : { ...previous, blankDraftAttachments: (previous.blankDraftAttachments ?? []).filter(item => item.id !== id) };
    setBusyState(true);
    try { if (await flush.commit(next, true)) { stateRef.current = next; setState(next); } else setError("Screenshot could not be removed. Please try again."); }
    finally { setBusyState(false); }
  }
  async function send() {
    if (!stateRef.current || stateRef.current.activeProjectId || !stateRef.current.blankDraft.trim() || busyRef.current) return;
    setBusyState(true);
    try {
      if (!await flush.settled()) { setError("Your draft could not be saved. Please retry before submitting."); return; }
      if (settings.automaticCapture) {
        const available = await refreshMonitors();
        if (!available) return;
        if (!available.some(monitor => !settings.disabledMonitorIds.includes(monitor.id))) { setError("No enabled monitor is available. Enable a connected monitor in Settings or turn off automatic capture."); return; }
      }
      const previous = stateRef.current!;
      const used = new Set(previous.projects.map(project => project.name));
      let number = 1;
      while (used.has(`Project ${number}`)) number++;
      const project: Project = { id: crypto.randomUUID(), name: `Project ${number}`, prompts: [{ text: previous.blankDraft, submittedAt: new Date().toISOString(), attachments: previous.blankDraftAttachments ?? [] }], draft: "", draftAttachments: [] };
      const next = { ...previous, projects: [...previous.projects, project], activeProjectId: project.id, blankDraft: "", blankDraftAttachments: [] };
      if (await flush.commit(next)) { stateRef.current = next; setState(next); }
      else setError("Your project could not be saved. Please retry before submitting.");
    } finally { setBusyState(false); }
  }
  async function confirmDelete(projectId: string) {
    const previous = stateRef.current;
    if (!previous || busyRef.current) return;
    const next = { ...previous, projects: previous.projects.filter(project => project.id !== projectId), activeProjectId: previous.activeProjectId === projectId ? null : previous.activeProjectId };
    setBusyState(true);
    try {
      if (await flush.commit(next)) { stateRef.current = next; setState(next); if (previous.activeProjectId === projectId) setView("prompt"); setDeleting(null); }
      else setError("Project could not be deleted. Please try again.");
    } finally { setBusyState(false); }
  }
  const listed = [...(state?.projects ?? [])].filter(project => project.name.toLowerCase().includes(search.toLowerCase())).sort((a, b) => b.prompts[b.prompts.length - 1].submittedAt.localeCompare(a.prompts[a.prompts.length - 1].submittedAt));
  const deleteProject = state?.projects.find(project => project.id === deleting);

  return <main className="glass" inert={closing || busy}>
    {edges.map(edge => <div key={edge} className={`resize resize-${edge}`} onMouseDown={event => { if (event.button === 0) void appWindow.startResizeDragging(edge); }} />)}
    <header className="titlebar" onMouseDown={event => startHeaderDrag(event, () => void appWindow.startDragging())}><span>TutorPoint</span><div className="window-controls"><button aria-label="Minimize" onClick={() => void appWindow.minimize()}>−</button><button aria-label="Close" disabled={!closeReady} onClick={() => void appWindow.close()}>×</button></div></header>
    {error && <div className="project-error" role="alert">{error}</div>}
    {view === "settings" ? <section className="settings" aria-label="Settings">
      <div className="project-heading"><button className="round-icon action-icon" aria-label="Back" onClick={() => setView("prompt")}><ArrowIcon direction="left" /></button><h1>Settings</h1></div>
      <div className="settings-content"><label><input type="checkbox" checked={settings.automaticCapture} onChange={event => changeSettings({ ...settings, automaticCapture: event.target.checked })} /> Automatic capture</label>
      <label><input type="checkbox" checked={settings.visualCallouts} onChange={event => changeSettings({ ...settings, visualCallouts: event.target.checked })} /> Visual callouts</label>
      <p>Automatic captures and visual callouts will be used when AI guidance is available.</p>
      <h2>Capture monitors</h2><button onClick={() => void refreshMonitors()}>Refresh monitors</button>
      {monitorError && <p>Monitors unavailable.</p>}
      {!monitorError && monitors.length === 0 && <p>No connected monitors.</p>}
      {monitors.map(monitor => <label key={monitor.id}><input type="checkbox" checked={!settings.disabledMonitorIds.includes(monitor.id)} onChange={event => changeSettings({ ...settings, disabledMonitorIds: event.target.checked ? settings.disabledMonitorIds.filter(id => id !== monitor.id) : [...settings.disabledMonitorIds, monitor.id] })} /> {monitor.name}</label>)}
      </div>
    </section> : view === "projects" ? <section className="project-list" aria-label="Projects">
      <div className="project-heading"><button className="round-icon action-icon" aria-label="Back" onClick={() => { setView("prompt"); setMenu(null); }}><ArrowIcon direction="left" /></button><h1>Projects</h1></div>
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
      {active && <div className="conversation" aria-label="Conversation">{active.prompts.map((prompt, index) => <div className="conversation-prompt" key={index}><p>{prompt.text}</p><div className="submitted-captures">{(prompt.attachments ?? []).map((attachment, number) => <button key={attachment.id} aria-label={`View submitted screenshot ${number + 1}`} onClick={event => openViewer(attachment, active.id, event.currentTarget)}><CaptureImage attachment={attachment} projectId={active.id} onError={imageError} /></button>)}</div></div>)}</div>}
      <section className="prompt" aria-label="Task prompt">
        <textarea aria-label="Describe your task" placeholder="Describe what you'd like to do..." value={draft} disabled={!state} onChange={event => setDraft(event.target.value)} onKeyDown={event => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); send(); } }} />
        <div className="draft-captures">{attachments.map((attachment, index) => <div className="draft-capture" key={attachment.id}><button aria-label={`View screenshot ${index + 1}`} onClick={event => openViewer(attachment, active?.id ?? null, event.currentTarget)}><CaptureImage attachment={attachment} projectId={active?.id ?? null} onError={imageError} showBoundary={false} /><span>{index + 1}</span></button><button className="round-icon remove-capture" aria-label={`Remove screenshot ${index + 1}`} onClick={() => void removeAttachment(attachment.id)}><CloseIcon /></button></div>)}</div>
        <button className="select-capture" aria-label="Select screen region" disabled={!state} onClick={() => void selectRegion()}>▧</button>
        <button className="round-icon action-icon send" aria-label="Send task" disabled={!state || !!active || !draft.trim()} onClick={send}><ArrowIcon /></button>
      </section>
      <section className="guidance" aria-label="Guidance"><span>Guidance will appear here</span><div className="steps" aria-label="Step controls"><button disabled aria-label="Previous step">←</button><button disabled aria-label="Next step">→</button><button disabled>Done</button></div></section>
    </>}
    <nav className="footer" aria-label="Projects and settings"><button disabled={!state} onClick={() => { setView("projects"); setMenu(null); }}>▱ &nbsp; Projects</button><button onClick={() => { setView("settings"); void refreshMonitors(); }}>⚙ &nbsp; Settings</button><button disabled={!state} onClick={() => { update(previous => ({ ...previous, activeProjectId: null })); setView("prompt"); setMenu(null); }}>＋ &nbsp; New Project</button></nav>
    {viewer && <div className="dialog-backdrop"><div className="capture-viewer" role="dialog" aria-modal="true" aria-label="Screenshot viewer"><button className="round-icon" ref={viewerClose} aria-label="Close screenshot viewer" onClick={closeViewer}><CloseIcon /></button><CaptureImage attachment={viewer.attachment} projectId={viewer.projectId} onError={imageError} /></div></div>}
    {deleteProject && <div className="dialog-backdrop"><div className="dialog" role="dialog" aria-modal="true" aria-labelledby="delete-title"><h2 id="delete-title">Delete {deleteProject.name}?</h2><p>This deletion is permanent.</p><div><button onClick={() => setDeleting(null)}>Cancel</button><button onClick={() => void confirmDelete(deleteProject.id)}>Delete</button></div></div></div>}
  </main>;
}

createRoot(document.getElementById("root")!).render(<React.StrictMode><ProjectApp persistence={persistence} /></React.StrictMode>);
