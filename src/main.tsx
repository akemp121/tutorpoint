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
import { createProjectStore, recoverInterrupted, type ProjectPrompt, type ProjectState } from "./projectStore";
import { AssistantMarkdown } from "./AssistantMarkdown";
import { DismissibleError } from "./DismissibleError";
import { OpenAiSettings } from "./OpenAiSettings";
import { loadAiOptions, saveAiOptions } from "./openAiPreferences";
import { aiError, generateTitle, makeUserItem, materialize, prepareImages, streamAnswer, streamTutoringAnswer, usedCaptureIds, validateImageBudget, type AiOptions, type Answer, type TurnControl } from "./aiConversation";
import { beginTurn, contextFor, replaceProject, setComposer, updateTurn } from "./aiProject";
import { applyTutoring, completeTutoringStep, emptyTutoring, navigateTutoring, tutoringContext, tutoringSteps } from "./tutoring";
import { HistoricalTutoringPlan, TutoringGuidance } from "./TutoringGuidance";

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

function StopIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="2" /></svg>;
}

type Activity = { searching: boolean; stopping: boolean; preparing?: boolean; preview?: ProjectPrompt };
const noPrompts: ProjectPrompt[] = [];
const stoppedMessage = "Response stopped.";
const missingKeyMessage = "Add your OpenAI API key in Settings before sending. Your draft is unchanged.";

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
  const committingTurn = useRef(false);
  const waitingForStorage = useRef(new Set<() => void>());
  const deferred = useRef<((state: ProjectState) => ProjectState)[]>([]);
  const runs = useRef(new Map<string, AbortController>());
  const blankRun = useRef<string | null>(null);
  const titles = useRef(new Map<string, AbortController>());
  const partialCheckpoints = useRef(new Map<string, () => void>());
  const conversation = useRef<HTMLDivElement | null>(null);
  const latestTurn = useRef<HTMLElement | null>(null);
  const guidancePanel = useRef<HTMLDivElement | null>(null);
  const [savingStep, setSavingStep] = useState<string | null>(null);
  const followConversation = useRef(true);
  const anchoredTurn = useRef("");
  const workArea = useRef<HTMLDivElement | null>(null);
  const textarea = useRef<HTMLTextAreaElement | null>(null);
  const [activity, setActivity] = useState<Record<string, Activity>>({});
  const [dismissedErrors, setDismissedErrors] = useState<ReadonlySet<string>>(new Set());
  function dismissError(key: string) { setDismissedErrors(previous => new Set(previous).add(key)); }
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
    if (!value) releaseStorage();
  }
  function releaseStorage() {
    drainDeferred();
    if (busyRef.current || committingTurn.current) return;
    for (const wake of [...waitingForStorage.current]) wake();
  }
  function drainDeferred() {
    if (!busyRef.current && !committingTurn.current && !flush.isClosing() && deferred.current.length) {
      const batch = deferred.current.splice(0);
      update(previous => batch.reduce((next, change) => change(next), previous));
    }
  }
  function fromRequest(change: (state: ProjectState) => ProjectState) {
    if (busyRef.current || committingTurn.current || flush.isClosing()) deferred.current.push(change);
    else update(change);
  }
  function markActivity(id: string, change: Partial<Activity> | null) {
    setActivity(previous => {
      const next = { ...previous };
      if (change === null) delete next[id];
      else next[id] = { ...(previous[id] ?? { searching: false, stopping: false }), ...change };
      return next;
    });
  }
  function stopRun(id: string) {
    const run = runs.current.get(id);
    if (!run || run.signal.aborted) return;
    markActivity(id, { stopping: true });
    run.abort();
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
      if (flush.isClosing() || busyRef.current || committingTurn.current) return;
      for (const checkpoint of partialCheckpoints.current.values()) checkpoint();
      setClosing(true);
      void flush.close(() => appWindow.destroy()).finally(() => { setClosing(false); releaseStorage(); });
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
    if (committingTurn.current) { deferred.current.push(change); return; }
    const next = change(stateRef.current);
    if (next === stateRef.current) return;
    stateRef.current = next;
    setState(next);
    flush.update(next);
  }
  const active = state?.projects.find(project => project.id === state.activeProjectId);
  const pending = state?.pendingFirst?.find(entry => entry.id === state.activeProjectId);
  const scope = active?.id ?? pending?.id ?? null;
  const runId = scope ?? blankRun.current;
  const currentActivity = runId ? activity[runId] : undefined;
  const preview = currentActivity?.preview ?? (pending?.status === "pending" ? pending.prompt : undefined);
  const savedPrompts = active?.prompts ?? noPrompts;
  const prompts = preview && savedPrompts[savedPrompts.length - 1]?.submittedAt !== preview.submittedAt ? [...savedPrompts, preview] : savedPrompts;
  const hasConversation = prompts.length > 0;
  const turnKey = hasConversation ? `${runId}:${prompts.length}:${prompts[prompts.length - 1].submittedAt}` : "";
  React.useLayoutEffect(() => {
    const panel = conversation.current;
    const latest = latestTurn.current;
    if (!panel || !latest) { anchoredTurn.current = ""; return; }
    if (anchoredTurn.current !== turnKey) {
      anchoredTurn.current = turnKey;
      followConversation.current = true;
      panel.scrollTop = latest.offsetTop;
    } else if (followConversation.current && savedPrompts[savedPrompts.length - 1]?.response?.text) {
      panel.scrollTop = panel.scrollHeight - panel.clientHeight;
    }
  }, [turnKey, view, savedPrompts]);
  const composerLocked = !!currentActivity || pending?.status === "pending" || active?.prompts[active.prompts.length - 1]?.response?.status === "streaming";
  const tutoring = active?.tutoring;
  const plan = tutoring?.activePlan == null ? undefined : tutoring.plans[tutoring.activePlan];
  const planAnchor = plan?.groups[plan.groups.length - 1]?.promptIndex;
  function viewStep(delta: -1 | 1) {
    if (!scope || savingStep === scope) return;
    update(previous => replaceProject(previous, scope, project => project.tutoring ? {
      ...project, tutoring: navigateTutoring(project.tutoring, delta),
    } : project));
  }
  async function doneStep() {
    if (!scope || !plan || !tutoring || busyRef.current || committingTurn.current || runs.current.has(scope) || flush.isClosing()) return;
    if (plan.viewed !== plan.completed || plan.completed >= tutoringSteps(plan).length) return;
    setSavingStep(scope);
    try {
      await withTurnStorage(new AbortController().signal, async previous => {
        const current = previous.projects.find(project => project.id === scope);
        if (current?.tutoring !== tutoring || previous.activeProjectId !== scope) return;
        const next = replaceProject(previous, scope, project => ({ ...project, tutoring: completeTutoringStep(tutoring) }));
        if (await flush.commit(next, true)) {
          publish(next);
          setError(message => message.startsWith("Step progress could not be saved.") ? "" : message);
        } else setError("Step progress could not be saved. Press Done to try again.");
      });
    } catch {
      setError("Step progress could not be saved. Press Done to try again.");
    } finally { setSavingStep(null); }
  }
  const draft = active ? active.draft : pending ? pending.prompt.text : state?.blankDraft ?? "";
  function setDraft(value: string) {
    if (!composerLocked) update(previous => setComposer(previous, scope, prompt => ({ ...prompt, text: value })));
  }
  const attachments: CaptureAttachment[] = currentActivity ? [] : (active ? active.draftAttachments : pending ? pending.prompt.attachments : state?.blankDraftAttachments) ?? [];
  // Modern WebView2 sizes the textarea via field-sizing. Retain autosizing on older engines.
  React.useLayoutEffect(() => {
    const field = textarea.current;
    const area = workArea.current;
    if (!field || !area || !hasConversation || CSS.supports("field-sizing", "content")) return;
    function measure() {
      if (!field) return;
      const scroll = field.scrollTop;
      field.style.height = "0px";
      field.style.height = `${field.scrollHeight}px`;
      field.scrollTop = scroll;
    }
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(area);
    return () => { observer.disconnect(); field.style.height = ""; };
  }, [draft, hasConversation, view, composerLocked]);
  async function selectRegion() {
    if (!stateRef.current || busyRef.current || committingTurn.current || composerLocked) return;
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
    if (!previous || busyRef.current || committingTurn.current || composerLocked) return;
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
  async function withTurnStorage<T>(signal: AbortSignal, operation: (previous: ProjectState) => Promise<T>): Promise<T> {
    while (busyRef.current || committingTurn.current) {
      signal.throwIfAborted();
      await new Promise<void>(resolve => {
        function wake() {
          waitingForStorage.current.delete(wake);
          signal.removeEventListener("abort", wake);
          resolve();
        }
        waitingForStorage.current.add(wake);
        signal.addEventListener("abort", wake, { once: true });
      });
    }
    signal.throwIfAborted();
    const previous = stateRef.current;
    if (!previous || flush.isClosing()) throw new Error("Project storage is unavailable. Please try again.");
    committingTurn.current = true;
    try { return await operation(previous); }
    finally { committingTurn.current = false; releaseStorage(); }
  }
  function publish(next: ProjectState) {
    stateRef.current = next;
    setState(next);
  }
  async function persistTurn(source: string | null, id: string, prompt: ProjectPrompt, signal: AbortSignal) {
    return withTurnStorage(signal, async previous => {
      const next = beginTurn(previous, source, id, prompt);
      if (!await flush.commit(next)) return false;
      if (blankRun.current === id) blankRun.current = null;
      publish(next);
      markActivity(id, { preview: undefined });
      return true;
    });
  }
  function finishTurn(previous: ProjectState, id: string, answer: Answer, model: string) {
    const started = updateTurn(previous, id, answer.text, undefined, true);
    const completed = updateTurn(started, id, answer.text, { answer, model });
    const project = completed.projects.find(item => item.id === id);
    if (project?.titleState !== "prompt") return { completed };
    return { completed: replaceProject(completed, id, item => ({ ...item, titleState: "attempted" })), titlePrompt: project.prompts[0].text };
  }
  async function send() {
    if (!stateRef.current || busyRef.current || committingTurn.current || flush.isClosing() || composerLocked || !draft.trim() || (!scope && blankRun.current)) return;
    const id = scope ?? crypto.randomUUID();
    if (runs.current.has(id)) return;
    const control = new AbortController();
    runs.current.set(id, control);
    if (!scope) blankRun.current = id;
    const prompt: ProjectPrompt = { text: draft, attachments, submittedAt: new Date().toISOString() };
    const options = aiOptions;
    const tutoringMode = !active || !!active.tutoring;
    setError("");
    markActivity(id, { preview: prompt });
    let submitted = false;
    let text = "";
    let saved = "";
    let outputStarted = false;
    let savedStart = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    function checkpoint() {
      if (timer) clearTimeout(timer);
      timer = undefined;
      if (text === saved && outputStarted === savedStart) return;
      const snapshot = text;
      const started = outputStarted;
      saved = snapshot;
      savedStart = started;
      fromRequest(previous => updateTurn(previous, id, snapshot, undefined, started));
    }
    partialCheckpoints.current.set(id, checkpoint);
    try {
      const configured = await invoke<boolean>("ai_key_status");
      control.signal.throwIfAborted();
      if (!configured) throw new Error(missingKeyMessage);
      if (!tutoringMode && settings.automaticCapture) {
        const available = await invoke<CaptureMonitor[]>("list_capture_monitors").catch(() => { throw new Error("Monitors could not be loaded. Please try again."); });
        control.signal.throwIfAborted();
        if (!available.some(monitor => !settings.disabledMonitorIds.includes(monitor.id))) throw new Error("No enabled monitor is available. Enable a connected monitor in Settings or turn off automatic capture.");
      }
      const images = await prepareImages(scope, attachments, control.signal);
      control.signal.throwIfAborted();
      const user = makeUserItem(prompt.text, attachments);
      validateImageBudget(materialize([user], images));
      submitted = await persistTurn(scope, id, prompt, control.signal);
      if (!submitted) throw new Error("Your draft could not be submitted to local storage. Please retry before sending.");
      control.signal.throwIfAborted();
      const history = contextFor(active, options.model);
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
      control.signal.throwIfAborted();
      const turn: TurnControl = {
        signal: control.signal,
        onUpdate(event) {
          if ("interruptedText" in event) { text = event.interruptedText; return; }
          if (control.signal.aborted) return;
          if ("searching" in event) markActivity(id, { searching: event.searching });
          else if ("preparing" in event) markActivity(id, { preparing: event.preparing, searching: false });
          else if ("started" in event) { outputStarted = true; checkpoint(); }
          else if ("text" in event) {
            text += event.text;
            if (!saved) checkpoint();
            else if (!timer) timer = setTimeout(checkpoint, 180);
          }
        },
      };
      const answer = tutoringMode
        ? await streamTutoringAnswer(options, history.items, user, images, history.inputTokens, turn, tutoringContext(active?.tutoring),
          directive => { applyTutoring(active?.tutoring ?? emptyTutoring(), directive, active?.prompts.length ?? 0); })
        : await streamAnswer(options, history.items, user, images, history.inputTokens, turn);
      control.signal.throwIfAborted();
      checkpoint();
      await withTurnStorage(control.signal, async previous => {
        const { completed, titlePrompt } = finishTurn(previous, id, answer, options.model);
        if (completed === previous) return;
        if (!await flush.commit(completed, true)) throw new Error("TutorPoint could not save the response. Your request can be retried.");
        if (control.signal.aborted) {
          const interrupted = updateTurn(previous, id, text, { error: stoppedMessage });
          if (!await flush.commit(interrupted, true)) flush.update(interrupted);
          publish(interrupted);
          return;
        }
        publish(completed);
        if (titlePrompt !== undefined) void requestTitle(id, titlePrompt, loadAiOptions());
      });
    } catch (error) {
      if (submitted) fromRequest(previous => updateTurn(previous, id, text, { error: control.signal.aborted ? stoppedMessage : aiError(error) }));
      else if (!control.signal.aborted && !flush.isClosing()) setError(aiError(error));
    } finally {
      if (timer) clearTimeout(timer);
      runs.current.delete(id);
      if (blankRun.current === id) blankRun.current = null;
      partialCheckpoints.current.delete(id);
      markActivity(id, null);
    }
  }
  async function confirmDelete(projectId: string) {
    const previous = stateRef.current;
    if (!previous || busyRef.current || committingTurn.current) return;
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
    {error && <DismissibleError message={error} className="project-error" onDismiss={() => setError("")} />}
    {view === "settings" ? <section className="settings" aria-label="Settings">
      <div className="project-heading"><button className="round-icon action-icon" aria-label="Back" onClick={() => setView("prompt")}><ArrowIcon direction="left" /></button><h1>Settings</h1></div>
      <div className="settings-content"><OpenAiSettings options={aiOptions} onChange={changeAiOptions} onKeySaved={() => setError(previous => previous === missingKeyMessage ? "" : previous)} /><label><input type="checkbox" checked={settings.automaticCapture} onChange={event => changeSettings({ ...settings, automaticCapture: event.target.checked })} /> Automatic capture</label>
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
      <div className={`work-area${hasConversation ? " work-area--conversation" : ""}`} ref={workArea}>
        {hasConversation && <div className="conversation" aria-label="Conversation" tabIndex={0} ref={conversation} onScroll={() => {
          const panel = conversation.current;
          if (panel && latestTurn.current) followConversation.current = panel.scrollTop >= latestTurn.current.offsetTop - 2 && panel.scrollHeight - panel.scrollTop - panel.clientHeight < 48;
        }}>{prompts.map((prompt, index) => {
          const latest = index === prompts.length - 1;
          const errorKey = `${scope}:${index}:${prompt.submittedAt}`;
          const response = prompt.response;
          const historical = tutoring?.plans.find(item => item !== plan && item.groups[0].promptIndex === index);
          const historicalSteps = historical ? tutoringSteps(historical) : [];
          const isPlanAnchor = !!plan && planAnchor === index;
          const steps = isPlanAnchor ? tutoringSteps(plan) : [];
          const generating = latest && !!currentActivity && (!response?.text || currentActivity.searching || currentActivity.stopping || currentActivity.preparing);
          return <section className="conversation-turn" key={`${index}:${prompt.submittedAt}`} ref={latest ? latestTurn : undefined}>
            <div className="conversation-prompt"><p>{prompt.text}</p><div className="submitted-captures">{(prompt.attachments ?? []).map((attachment, number) => <button key={attachment.id} aria-label={`View submitted screenshot ${number + 1}`} onClick={event => openViewer(attachment, scope, event.currentTarget)}><CaptureImage attachment={attachment} projectId={scope} onError={imageError} /></button>)}</div></div>
            {generating && <div className="response-progress" role="status"><span className="ai-spinner" aria-hidden="true" /><span>{currentActivity.stopping ? "Stopping response…" : currentActivity.searching ? "Searching the web…" : currentActivity.preparing ? "Preparing guidance…" : "Generating response…"}</span></div>}
            {response && (response.text || response.status === "interrupted") && <article className="conversation-answer" aria-label="TutorPoint response">
              {response.text && <AssistantMarkdown text={historical ? "" : response.text} citations={response.citations} />}
              {response.status === "interrupted" && <div className="response-failed"><small>{response.text ? "Interrupted" : "Response did not complete"}</small>
                {response.error && !dismissedErrors.has(errorKey) && <DismissibleError message={response.error} onDismiss={() => dismissError(errorKey)} />}
              </div>}
            </article>}
            {historical && <HistoricalTutoringPlan overview={historical.overview} steps={historicalSteps.map(text => ({ text }))} presentedCount={Math.min(historicalSteps.length, historical.completed + 1)} completed={historical.completed === historicalSteps.length} />}
            {isPlanAnchor && <div ref={guidancePanel} tabIndex={-1}><TutoringGuidance steps={steps.map(text => ({ text }))} viewedIndex={plan.viewed} presentedCount={Math.min(steps.length, plan.completed + 1)} completed={plan.completed === steps.length} doneDisabled={composerLocked || savingStep === scope} onViewStep={index => viewStep(index < plan.viewed ? -1 : 1)} onDone={() => void doneStep()} /></div>}
          </section>;
        })}</div>}
        {pending?.status === "failed" && <div className="response-failed pending-error"><small>Response did not complete</small>{pending.error && !dismissedErrors.has(`${pending.id}:${pending.prompt.submittedAt}`) && <DismissibleError message={pending.error} onDismiss={() => dismissError(`${pending.id}:${pending.prompt.submittedAt}`)} />}</div>}
        <section className="prompt" aria-label="Task prompt">
          <textarea ref={textarea} rows={1} aria-label="Describe your task" placeholder={currentActivity ? "" : "Describe what you'd like to do..."} value={currentActivity ? "" : draft} disabled={!state || composerLocked} onChange={event => setDraft(event.target.value)} onKeyDown={event => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send(); } }} />
          <div className="draft-captures">{attachments.map((attachment, index) => <div className="draft-capture" key={attachment.id}><button aria-label={`View screenshot ${index + 1}`} onClick={event => openViewer(attachment, scope, event.currentTarget)}><CaptureImage attachment={attachment} projectId={scope} onError={imageError} showBoundary={false} /><span>{index + 1}</span></button><button className="round-icon remove-capture" aria-label={`Remove screenshot ${index + 1}`} disabled={composerLocked} onClick={() => void removeAttachment(attachment.id)}><CloseIcon /></button></div>)}</div>
          <div className="composer-actions">
            <button className="select-capture" aria-label="Select screen region" disabled={!state || composerLocked} onClick={() => void selectRegion()}>▧</button>
            {planAnchor !== undefined && planAnchor < prompts.length - 1 && <button type="button" className="tutoring-return" onClick={() => { guidancePanel.current?.scrollIntoView({ block: "start" }); guidancePanel.current?.focus({ preventScroll: true }); }}>Return to guidance</button>}
            <button className="round-icon action-icon send" type="button" aria-label={currentActivity ? "Stop response" : "Send task"} disabled={currentActivity ? currentActivity.stopping : !state || composerLocked || !draft.trim()} onClick={() => { if (currentActivity && runId) stopRun(runId); else void send(); }}>{currentActivity ? <StopIcon /> : <ArrowIcon />}</button>
          </div>
        </section>
      </div>
    </>}
    <nav className="footer" aria-label="Projects and settings"><button disabled={!state} onClick={() => { setView("projects"); setMenu(null); }}>▱ &nbsp; Projects</button><button onClick={() => { setView("settings"); void refreshMonitors(); }}>⚙ &nbsp; Settings</button><button disabled={!state} onClick={() => { update(previous => ({ ...previous, activeProjectId: null })); setView("prompt"); setMenu(null); setError(""); }}>＋ &nbsp; New Project</button></nav>
    {viewer && <div className="dialog-backdrop"><div className="capture-viewer" role="dialog" aria-modal="true" aria-label="Screenshot viewer"><button className="round-icon" ref={viewerClose} aria-label="Close screenshot viewer" onClick={closeViewer}><CloseIcon /></button><CaptureImage attachment={viewer.attachment} projectId={viewer.projectId} onError={imageError} /></div></div>}
    {deleteProject && <div className="dialog-backdrop"><div className="dialog" role="dialog" aria-modal="true" aria-labelledby="delete-title"><h2 id="delete-title">Delete {deleteProject.name}?</h2><p>This deletion is permanent.</p><div><button onClick={() => setDeleting(null)}>Cancel</button><button onClick={() => void confirmDelete(deleteProject.id)}>Delete</button></div></div></div>}
  </main>;
}

createRoot(document.getElementById("root")!).render(<React.StrictMode><ProjectApp persistence={persistence} /></React.StrictMode>);
