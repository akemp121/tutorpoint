import React, { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { getCurrentWindow } from "@tauri-apps/api/window";
import "./style.css";
import "./ai-ui.css";
import { startHeaderDrag } from "./header-drag";
import { createCloseFlush } from "./closeFlush";
import { CaptureImage } from "./CaptureImages";
import { loadCaptureSettings, saveCaptureSettings, type CaptureAttachment, type CaptureMonitor, type CaptureSettings } from "./capture";

import { invoke } from "@tauri-apps/api/core";
import { createProjectStore, recoverInterrupted, type AiCitation, type ProjectPrompt, type ProjectState } from "./projectStore";
import { OpenAiSettings } from "./OpenAiSettings";
import { loadAiOptions, saveAiOptions } from "./openAiPreferences";
import { aiError, generateTitle, makeUserItem, materialize, prepareImages, safeCitationUrl, streamAnswer, usedCaptureIds, validateImageBudget, type AiOptions } from "./aiConversation";
import { beginTurn, contextFor, replaceProject, setComposer, updateTurn } from "./aiProject";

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

function Spinner({ label }: { label: string }) {
  return <span className="ai-spinner" role="status" aria-label={label} title={label} />;
}

function CitedText({ text, citations = [] }: { text: string; citations?: AiCitation[] }) {
  const chars = Array.from(text);
  const placed = new Set<number>();
  let cursor = 0;
  const links = citations.map((citation, index) => {
    const url = safeCitationUrl(citation.url);
    return url ? <a key={index} className="citation" href={url} aria-label={citation.title} title={citation.title}
      onClick={event => { event.preventDefault(); void invoke("open_citation", { url }).catch(() => {}); }}>[{index + 1}]</a> : null;
  });
  const ordered = citations.map((citation, index) => ({ citation, index })).sort((a, b) => (a.citation.endIndex ?? Infinity) - (b.citation.endIndex ?? Infinity));
  const inline = ordered.flatMap(({ citation, index }) => {
    const end = citation.endIndex;
    if (!links[index] || end === undefined || end < cursor || end > chars.length) return [];
    const prefix = chars.slice(cursor, end).join("");
    cursor = end;
    placed.add(index);
    return [prefix, links[index]];
  });
  return <>{inline}{chars.slice(cursor).join("")}{links.filter((_, index) => !placed.has(index))}</>;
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
  const deferred = useRef<((state: ProjectState) => ProjectState)[]>([]);
  const runs = useRef(new Map<string, AbortController>());
  const titles = useRef(new Map<string, AbortController>());
  const partialCheckpoints = useRef(new Map<string, () => void>());
  const conversation = useRef<HTMLDivElement | null>(null);
  const followConversation = useRef(true);
  const [activity, setActivity] = useState<Record<string, { searching: boolean }>>({});
  const [aiOptions, setAiOptions] = useState(loadAiOptions);
  function changeAiOptions(next: typeof aiOptions) {
    try { saveAiOptions(next); setAiOptions(next); }
    catch { setError("AI settings could not be saved."); }
  }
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
  function setBusyState(value: boolean) {
    busyRef.current = value;
    setBusy(value);
    if (!value) drainDeferred();
  }
  function drainDeferred() {
    if (!busyRef.current && !flush.isClosing() && deferred.current.length) {
      const batch = deferred.current.splice(0);
      update(previous => batch.reduce((next, change) => change(next), previous));
    }
  }
  function fromRequest(change: (state: ProjectState) => ProjectState) {
    if (busyRef.current || flush.isClosing()) deferred.current.push(change);
    else update(change);
  }
  function markActivity(id: string, searching: boolean | null) {
    setActivity(previous => {
      const next = { ...previous };
      if (searching === null) delete next[id];
      else next[id] = { searching };
      return next;
    });
  }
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
    () => setError(previous => previous.startsWith("Project data could not be saved.") ? "" : previous))).current;

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    appWindow.onCloseRequested(event => {
      event.preventDefault();
      if (flush.isClosing() || busyRef.current) return;
      for (const checkpoint of partialCheckpoints.current.values()) checkpoint();
      setClosing(true);
      void flush.close(() => appWindow.destroy()).finally(() => { setClosing(false); drainDeferred(); });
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
    persistence.load().then(data => {
      if (!mounted) return;
      const restored = recoverInterrupted(data);
      stateRef.current = restored;
      setState(restored);
      if (restored !== data) flush.update(restored);
    }, () => { if (mounted) setError("Project data could not be read. Your saved data has not been changed."); });
    return () => { mounted = false; };
  }, [persistence]);

  function update(change: (previous: ProjectState) => ProjectState) {
    if (!stateRef.current || flush.isClosing()) return;
    const next = change(stateRef.current);
    if (next === stateRef.current) return;
    stateRef.current = next;
    setState(next);
    flush.update(next);
  }
  const active = state?.projects.find(project => project.id === state.activeProjectId);
  const pending = state?.pendingFirst?.find(entry => entry.id === state.activeProjectId);
  const scope = active?.id ?? pending?.id ?? null;
  const currentActivity = scope ? activity[scope] : undefined;
  React.useLayoutEffect(() => { followConversation.current = true; }, [scope, view]);
  React.useLayoutEffect(() => {
    if (followConversation.current && conversation.current) conversation.current.scrollTop = conversation.current.scrollHeight;
  }, [active?.prompts, view]);
  const composerLocked = !!currentActivity || pending?.status === "pending" || active?.prompts[active.prompts.length - 1]?.response?.status === "streaming";
  const draft = active ? active.draft : pending ? pending.prompt.text : state?.blankDraft ?? "";
  function setDraft(value: string) {
    if (!composerLocked) update(previous => setComposer(previous, previous.activeProjectId, prompt => ({ ...prompt, text: value })));
  }
  const attachments: CaptureAttachment[] = (active ? active.draftAttachments : pending ? pending.prompt.attachments : state?.blankDraftAttachments) ?? [];
  async function selectRegion() {
    if (!stateRef.current || busyRef.current || composerLocked) return;
    setBusyState(true);
    try {
      if (!await flush.settled()) { setError("Save your changes before capturing a screenshot."); return; }
      const available = await refreshMonitors();
      if (!available) return;
      if (!available.some(monitor => !settings.disabledMonitorIds.includes(monitor.id))) { setError("No enabled monitor is available. Enable a connected monitor in Settings."); return; }
      const projectId = stateRef.current.activeProjectId;
      const attachment = await invoke<CaptureAttachment | null>("select_capture_region", { projectId, disabledMonitorIds: settings.disabledMonitorIds });
      if (!attachment) return;
      update(previous => setComposer(previous, projectId, prompt => ({ ...prompt, attachments: [...(prompt.attachments ?? []), attachment] })));
      if (!await flush.settled()) setError("The screenshot could not be saved. Retry saving or remove it before submitting.");
    } catch { setError("Screenshot capture failed. Existing attachments have been preserved."); }
    finally { setBusyState(false); }
  }
  async function removeAttachment(id: string) {
    const previous = stateRef.current;
    if (!previous || busyRef.current || composerLocked) return;
    const next = setComposer(previous, previous.activeProjectId, prompt => ({ ...prompt, attachments: (prompt.attachments ?? []).filter(item => item.id !== id) }));
    setBusyState(true);
    try { if (await flush.commit(next, true)) { stateRef.current = next; setState(next); } else setError("Screenshot could not be removed. Please try again."); }
    finally { setBusyState(false); }
  }
  async function requestTitle(id: string, firstPrompt: string, options: AiOptions) {
    const control = new AbortController();
    titles.current.set(id, control);
    try {
      if (!await flush.settled() || control.signal.aborted) return;
      const title = await generateTitle(options, firstPrompt, control.signal);
      if (title && !control.signal.aborted) fromRequest(previous => replaceProject(previous, id, project => project.titleState === "attempted" ? { ...project, name: title } : project));
    } catch { /* A title is optional. The prompt title remains. */ }
    finally { titles.current.delete(id); }
  }
  async function send() {
    if (!stateRef.current || busyRef.current || composerLocked || !draft.trim()) return;
    const id = scope ?? crypto.randomUUID();
    if (runs.current.has(id)) return;
    const prompt: ProjectPrompt = { text: draft, attachments, submittedAt: new Date().toISOString() };
    const options = aiOptions;
    const user = makeUserItem(prompt.text, attachments);
    const history = contextFor(active, options.model);
    let images: Map<string, string>;
    setError("");
    setBusyState(true);
    try {
      if (!await invoke<boolean>("ai_key_status")) { setError("Add your OpenAI API key in Settings before sending. Your draft is unchanged."); return; }
      if (settings.automaticCapture) {
        const available = await refreshMonitors();
        if (!available) return;
        if (!available.some(monitor => !settings.disabledMonitorIds.includes(monitor.id))) { setError("No enabled monitor is available. Enable a connected monitor in Settings or turn off automatic capture."); return; }
      }
      images = await prepareImages(scope, attachments);
      validateImageBudget(materialize([user], images));
      const previous = stateRef.current!;
      const next = beginTurn(previous, scope, id, prompt);
      if (!await flush.commit(next)) { setError("Your draft could not be submitted to local storage. Please retry before sending."); return; }
      stateRef.current = next;
      setState(next);
      markActivity(id, false);
    } catch (error) { setError(aiError(error)); return; }
    finally { setBusyState(false); }

    const control = new AbortController();
    runs.current.set(id, control);
    let text = "";
    let saved = "";
    let timer: ReturnType<typeof setTimeout> | undefined;
    function checkpoint() {
      if (timer) clearTimeout(timer);
      timer = undefined;
      if (text === saved) return;
      const snapshot = text;
      saved = snapshot;
      fromRequest(previous => updateTurn(previous, id, snapshot));
    }
    partialCheckpoints.current.set(id, checkpoint);
    try {
      const ids = usedCaptureIds(history.items);
      if (ids.size && active) {
        const previous = [...new Map(active.prompts.flatMap(item => item.attachments ?? []).filter(c => ids.has(c.id) && !images.has(c.id)).map(c => [c.id, c])).values()];
        try {
          for (const [key, value] of await prepareImages(active.id, previous, control.signal)) images.set(key, value);
        } catch (error) {
          if (control.signal.aborted) throw error;
          throw new Error("A screenshot from earlier in this project could not be read. Restore the file or start a new project to continue without it.");
        }
      }
      const answer = await streamAnswer(options, history.items, user, images, history.inputTokens, {
        signal: control.signal,
        onUpdate(event) {
          if ("searching" in event) markActivity(id, event.searching);
          else {
            text += event.text;
            if (!saved) checkpoint();
            else if (!timer) timer = setTimeout(checkpoint, 180);
          }
        },
      });
      if (control.signal.aborted) throw new Error("Response stopped.");
      fromRequest(previous => {
        const started = updateTurn(previous, id, answer.text);
        const completed = updateTurn(started, id, answer.text, { answer, model: options.model });
        const project = completed.projects.find(item => item.id === id);
        if (project?.titleState !== "prompt") return completed;
        queueMicrotask(() => {
          if (stateRef.current?.projects.find(item => item.id === id)?.titleState === "attempted") void requestTitle(id, project.prompts[0].text, loadAiOptions());
        });
        return replaceProject(completed, id, item => ({ ...item, titleState: "attempted" }));
      });
    } catch (error) {
      fromRequest(previous => updateTurn(previous, id, text, { error: control.signal.aborted ? "Response stopped." : aiError(error) }));
    } finally {
      if (timer) clearTimeout(timer);
      runs.current.delete(id);
      partialCheckpoints.current.delete(id);
      markActivity(id, null);
    }
  }
  async function confirmDelete(projectId: string) {
    const previous = stateRef.current;
    if (!previous || busyRef.current) return;
    const next = { ...previous, projects: previous.projects.filter(project => project.id !== projectId), pendingFirst: previous.pendingFirst?.filter(entry => entry.id !== projectId), activeProjectId: previous.activeProjectId === projectId ? null : previous.activeProjectId };
    setBusyState(true);
    runs.current.get(projectId)?.abort();
    titles.current.get(projectId)?.abort();
    try {
      if (await flush.commit(next)) { stateRef.current = next; setState(next); if (previous.activeProjectId === projectId) setView("prompt"); setDeleting(null); }
      else setError("Project could not be deleted. Please try again.");
    } finally { setBusyState(false); }
  }
  const entries = [
    ...(state?.projects ?? []).map(project => ({ id: project.id, name: project.name, time: project.prompts[project.prompts.length - 1].submittedAt, failed: false, project: true })),
    ...(state?.pendingFirst ?? []).map(entry => ({ id: entry.id, name: entry.prompt.text.trim() || "Untitled request", time: entry.prompt.submittedAt, failed: entry.status === "failed", project: false })),
  ];
  const listed = entries.filter(project => project.name.toLowerCase().includes(search.toLowerCase())).sort((a, b) => b.time.localeCompare(a.time));
  const deleteProject = entries.find(project => project.id === deleting);

  return <main className="glass" inert={closing || busy}>
    {edges.map(edge => <div key={edge} className={`resize resize-${edge}`} onMouseDown={event => { if (event.button === 0) void appWindow.startResizeDragging(edge); }} />)}
    <header className="titlebar" onMouseDown={event => startHeaderDrag(event, () => void appWindow.startDragging())}><span className="app-title">TutorPoint{Object.keys(activity).length > 0 && <Spinner label="Generating a response" />}</span><div className="window-controls"><button aria-label="Minimize" onClick={() => void appWindow.minimize()}>−</button><button aria-label="Close" disabled={!closeReady} onClick={() => void appWindow.close()}>×</button></div></header>
    {error && <div className="project-error" role="alert">{error}</div>}
    {view === "settings" ? <section className="settings" aria-label="Settings">
      <div className="project-heading"><button className="round-icon action-icon" aria-label="Back" onClick={() => setView("prompt")}><ArrowIcon direction="left" /></button><h1>Settings</h1></div>
      <div className="settings-content"><OpenAiSettings options={aiOptions} onChange={changeAiOptions} /><label><input type="checkbox" checked={settings.automaticCapture} onChange={event => changeSettings({ ...settings, automaticCapture: event.target.checked })} /> Automatic capture</label>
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
        {listed.length === 0 && <p>{entries.length ? "No matching projects" : "No projects yet"}</p>}
        {listed.map(project => <div className="project-item" key={project.id}>
          {renaming === project.id ? <form onSubmit={event => { event.preventDefault(); const trimmed = name.trim(); if (trimmed) update(previous => replaceProject(previous, project.id, item => ({ ...item, name: trimmed, titleState: "renamed" }))); setRenaming(null); }}><input aria-label={`Rename ${project.name}`} value={name} onChange={event => setName(event.target.value)} autoFocus /><button type="submit">Save</button><button type="button" onClick={() => setRenaming(null)}>Cancel</button></form> : <button className="project-open" onClick={() => { setError(""); update(previous => ({ ...previous, activeProjectId: project.id })); setView("prompt"); setMenu(null); }}><span className="project-name"><strong>{project.name}</strong>{project.failed && <span className="response-failed">Response failed</span>}</span><span>{new Date(project.time).toLocaleDateString()}</span></button>}
          {activity[project.id] && <Spinner label="Generating in this project" />}
          <div className="project-actions"><button aria-label={`Actions for ${project.name}`} aria-expanded={menu === project.id} onClick={() => setMenu(menu === project.id ? null : project.id)}>⋯</button>{menu === project.id && <div className="project-menu">{project.project && <button onClick={() => { setName(project.name); setRenaming(project.id); setMenu(null); }}>Rename</button>}<button onClick={() => { setDeleting(project.id); setMenu(null); }}>Delete</button></div>}</div>
        </div>)}
      </div>
    </section> : <>
      <h1 className="current-project">{active?.name ?? (pending ? (pending.prompt.text.trim() || "Untitled request") : "What do you need help with?")}</h1>
      {active && <div className="conversation" aria-label="Conversation" ref={conversation} onScroll={() => {
        const panel = conversation.current;
        if (panel) followConversation.current = panel.scrollHeight - panel.scrollTop - panel.clientHeight < 48;
      }}>{active.prompts.map((prompt, index) => <React.Fragment key={index}><div className="conversation-prompt"><p>{prompt.text}</p><div className="submitted-captures">{(prompt.attachments ?? []).map((attachment, number) => <button key={attachment.id} aria-label={`View submitted screenshot ${number + 1}`} onClick={event => openViewer(attachment, active.id, event.currentTarget)}><CaptureImage attachment={attachment} projectId={active.id} onError={imageError} /></button>)}</div></div>{prompt.response && <article className="conversation-answer" aria-label="TutorPoint response">
        {prompt.response.text && <p><CitedText text={prompt.response.text} citations={prompt.response.citations} /></p>}
        {prompt.response.status === "interrupted" && <small className="response-failed">{prompt.response.text ? "Interrupted: " : "Response did not complete: "}{prompt.response.error}</small>}
      </article>}</React.Fragment>)}</div>}
      {currentActivity && <div className="response-controls"><span role="status">{currentActivity.searching ? "Searching the web…" : "Generating response…"}</span><button onClick={() => { if (scope) runs.current.get(scope)?.abort(); }}>Stop</button></div>}
      {pending?.status === "failed" && <p className="response-failed" role="status">{pending.error}</p>}
      <section className="prompt" aria-label="Task prompt">
        <textarea aria-label="Describe your task" placeholder="Describe what you'd like to do..." value={draft} disabled={!state || composerLocked} onChange={event => setDraft(event.target.value)} onKeyDown={event => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send(); } }} />
        <div className="draft-captures">{attachments.map((attachment, index) => <div className="draft-capture" key={attachment.id}><button aria-label={`View screenshot ${index + 1}`} onClick={event => openViewer(attachment, scope, event.currentTarget)}><CaptureImage attachment={attachment} projectId={scope} onError={imageError} showBoundary={false} /><span>{index + 1}</span></button><button className="round-icon remove-capture" aria-label={`Remove screenshot ${index + 1}`} disabled={composerLocked} onClick={() => void removeAttachment(attachment.id)}><CloseIcon /></button></div>)}</div>
        <button className="select-capture" aria-label="Select screen region" disabled={!state || composerLocked} onClick={() => void selectRegion()}>▧</button>
        <button className="round-icon action-icon send" aria-label="Send task" disabled={!state || composerLocked || !draft.trim()} onClick={send}><ArrowIcon /></button>
      </section>
    </>}
    <nav className="footer" aria-label="Projects and settings"><button disabled={!state} onClick={() => { setView("projects"); setMenu(null); }}>▱ &nbsp; Projects</button><button onClick={() => { setView("settings"); void refreshMonitors(); }}>⚙ &nbsp; Settings</button><button disabled={!state} onClick={() => { update(previous => ({ ...previous, activeProjectId: null })); setView("prompt"); setMenu(null); setError(""); }}>＋ &nbsp; New Project</button></nav>
    {viewer && <div className="dialog-backdrop"><div className="capture-viewer" role="dialog" aria-modal="true" aria-label="Screenshot viewer"><button className="round-icon" ref={viewerClose} aria-label="Close screenshot viewer" onClick={closeViewer}><CloseIcon /></button><CaptureImage attachment={viewer.attachment} projectId={viewer.projectId} onError={imageError} /></div></div>}
    {deleteProject && <div className="dialog-backdrop"><div className="dialog" role="dialog" aria-modal="true" aria-labelledby="delete-title"><h2 id="delete-title">Delete {deleteProject.name}?</h2><p>This deletion is permanent.</p><div><button onClick={() => setDeleting(null)}>Cancel</button><button onClick={() => void confirmDelete(deleteProject.id)}>Delete</button></div></div></div>}
  </main>;
}

createRoot(document.getElementById("root")!).render(<React.StrictMode><ProjectApp persistence={persistence} /></React.StrictMode>);
