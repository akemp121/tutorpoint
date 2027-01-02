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
import { listen } from "@tauri-apps/api/event";
import { createProjectStore, latestScreenCapture, recordScreenCheck, recoverInterrupted, type Project, type ProjectPrompt, type ProjectState } from "./projectStore";
import { FreshProjectSuggestion, type FreshProjectDecision } from "./FreshProjectSuggestion";
import { copyFreshProjectAttachments, hasBlankDraft, openFreshProject } from "./freshProject";
import { createCalloutController } from "./visualCallouts";
import type { TutoringDiagram } from "./tutoringProtocol";
import { AlwaysOnTopToggle, ScreenCheckButton } from "./WindowControls";
import { AssistantMarkdown } from "./AssistantMarkdown";
import { DismissibleError } from "./DismissibleError";
import { OpenAiSettings } from "./OpenAiSettings";
import { loadAiOptions, saveAiOptions } from "./openAiPreferences";
import { aiError, generateTitle, makeUserItem, materialize, prepareImages, requestOpenAi, streamAnswer, streamTutoringAnswer, usedCaptureIds, validateImageBudget, type AiOptions, type Answer, type TurnControl } from "./aiConversation";
import { decideScreen } from "./screenDecision";
import { beginTurn, contextFor, recordTurnEvidence, replaceProject, setComposer, updateTurn } from "./aiProject";
import { applyTutoring, archivedTutoringStepId, completeTutoringStep, emptyTutoring, navigateTutoring, resolveTutoringStep, reviseTutoring, tutoringContext, tutoringSteps } from "./tutoring";
import { guidanceThreads, selectedGuidanceStep } from "./guidanceThreads";
import { ScreenCheckEntry } from "./ScreenCheckEntry";
import { GuidanceThread, ReturnToStep } from "./GuidanceThread";
import { HistoricalTutoringPlan, SupersededTutoringGuidance, TutoringGuidance } from "./TutoringGuidance";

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

function DecisionDialog({ label, onDismiss, children }: { label: string; onDismiss: () => void; children: React.ReactNode }) {
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement;
    panel.current?.focus();
    return () => { if (previous instanceof HTMLElement && previous.isConnected) previous.focus(); };
  }, []);
  return <div className="dialog-backdrop"><div className="dialog decision-dialog" role="dialog" aria-modal="true" aria-label={label} tabIndex={-1} ref={panel} onKeyDown={event => {
    if (event.key === "Escape") { event.preventDefault(); onDismiss(); }
    if (event.key !== "Tab") return;
    const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not([disabled])")];
    if (!buttons.length) { event.preventDefault(); return; }
    const active = buttons.findIndex(button => button === document.activeElement);
    event.preventDefault();
    buttons[(active < 0 ? event.shiftKey ? buttons.length - 1 : 0 : (active + (event.shiftKey ? -1 : 1) + buttons.length) % buttons.length)].focus();
  }}>{children}</div></div>;
}

type Activity = { searching: boolean; stopping: boolean; preparing?: boolean; capturingScreen?: boolean; preview?: ProjectPrompt };
type ScreenAnalysis = { id: string; capture: CaptureAttachment; control: AbortController; postDone: boolean; stepId?: string; reused?: boolean };
type FreshChoice = { reason: string; blankAtChoice: ProjectState; resolve: (value: FreshProjectDecision) => void };
const calloutController = createCalloutController({
  show: ({ captureId, rect }) => invoke<boolean>("show_visual_callout", { captureId, rect }),
  dismiss: () => invoke<void>("dismiss_visual_callout"),
  showSet: ({ captureId, parts }, generation) => invoke<boolean>("show_visual_diagram", { generation, captureId, parts }),
  closeItem: (generation, key) => invoke<void>("close_visual_callout_item", { generation, key }),
});
const noPrompts: ProjectPrompt[] = [];
const stoppedMessage = "Response stopped.";
const missingKeyMessage = "Add your OpenAI API key in Settings before sending. Your draft is unchanged.";

function screenDecisionContext(project: Project | undefined, submittedImages = 0) {
  const tutoring = project?.tutoring;
  const activePlan = tutoring?.activePlan == null ? undefined : tutoring.plans[tutoring.activePlan];
  const guidancePrompt = activePlan?.groups[0]?.promptIndex;
  return JSON.stringify({
    project: project?.name,
    taskRequest: guidancePrompt == null ? undefined : project?.prompts[guidancePrompt]?.text.slice(0, 1500),
    guidance: tutoringContext(tutoring),
    recentRequests: project?.prompts.filter(item => !item.screenCheck && !item.redirectedToFreshProject).slice(-4).map(item => item.text.slice(0, 1500)),
    evidence: { submittedImages, hasEarlierCheckpoint: !!project && !!latestScreenCapture(project) },
    declinedProjectShifts: project?.declinedProjectShifts ?? [],
  });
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
  const committingTurn = useRef(false);
  const waitingForStorage = useRef(new Set<() => void>());
  const deferred = useRef<((state: ProjectState) => ProjectState)[]>([]);
  const runs = useRef(new Map<string, AbortController>());
  const blankRun = useRef<string | null>(null);
  const titles = useRef(new Map<string, AbortController>());
  const partialCheckpoints = useRef(new Map<string, () => void>());
  const conversation = useRef<HTMLDivElement | null>(null);
  const latestTurn = useRef<HTMLElement | null>(null);
  const [savingStep, setSavingStep] = useState<string | null>(null);
  const [returnTarget, setReturnTarget] = useState<{ projectId: string; stepId: string } | null>(null);
  const guidanceHeading = useRef<HTMLDivElement | null>(null);
  const followConversation = useRef(true);
  const anchoredTurn = useRef("");
  const workArea = useRef<HTMLDivElement | null>(null);
  const textarea = useRef<HTMLTextAreaElement | null>(null);
  const [activity, setActivity] = useState<Record<string, Activity>>({});
  const [captureChoices, setCaptureChoices] = useState<Record<string, { dismissed: boolean; resolve: (choice: "allow" | "decline" | "cancel") => void }>>({});
  const [postDoneRetries, setPostDoneRetries] = useState<Record<string, CaptureAttachment>>({});
  const [freshChoices, setFreshChoices] = useState<Record<string, FreshChoice>>({});
  const [calloutCandidate, setCalloutCandidate] = useState<{ id: string; capture: CaptureAttachment; diagram: TutoringDiagram; guidance: Project["tutoring"] } | null>(null);
  const [visibleDiagram, setVisibleDiagram] = useState<{ generation: number; keys: ReadonlySet<string> } | null>(null);
  const [calloutEventsReady, setCalloutEventsReady] = useState(false);
  useEffect(() => {
    let live = true;
    const subscriptions = [
      listen<{ generation: number; key: string }>("visual-callout-closed", ({ payload }) => {
        if (!live || !calloutController.itemClosed(payload.generation, payload.key)) return;
        const keys = calloutController.getActiveKeys(payload.generation);
        setVisibleDiagram(previous => previous?.generation === payload.generation ? (keys.size ? { ...previous, keys } : null) : previous);
      }),
      listen<{ generation: number }>("visual-diagram-dismissed", ({ payload }) => {
        if (!live || !calloutController.diagramDismissed(payload.generation)) return;
        setVisibleDiagram(previous => previous?.generation === payload.generation ? null : previous);
      }),
    ];
    void Promise.allSettled(subscriptions).then(results => { if (live && results.every(result => result.status === "fulfilled")) setCalloutEventsReady(true); });
    return () => {
      live = false;
      for (const subscription of subscriptions) void subscription.then(unlisten => unlisten(), () => {});
    };
  }, []);
  const [dismissedErrors, setDismissedErrors] = useState<ReadonlySet<string>>(new Set());
  function dismissError(key: string) { setDismissedErrors(previous => new Set(previous).add(key)); }
  const [aiOptions, setAiOptions] = useState(loadAiOptions);
  function changeAiOptions(next: typeof aiOptions) {
    try { saveAiOptions(next); setAiOptions(next); }
    catch { setError("AI settings could not be saved."); }
  }
  const [settings, setSettings] = useState<CaptureSettings>(loadCaptureSettings);
  const captureSettingsRef = useRef(settings);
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
    try { saveCaptureSettings(next); captureSettingsRef.current = next; setSettings(next); }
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
  const composerLocked = !!currentActivity || (!!scope && savingStep === scope) || !!active?.pendingPostDoneCheck || pending?.status === "pending" || active?.prompts[active.prompts.length - 1]?.response?.status === "streaming";
  const tutoring = active?.tutoring;
  const plan = tutoring?.activePlan == null ? undefined : tutoring.plans[tutoring.activePlan];
  const planAnchor = plan?.groups[plan.groups.length - 1]?.promptIndex;
  const planComplete = !!plan && plan.completed === tutoringSteps(plan).length;
  const hidingNextStep = !!active?.pendingPostDoneCheck && !planComplete;
  const viewedIndex = plan ? (hidingNextStep ? Math.min(plan.viewed, Math.max(0, plan.completed - 1)) : plan.viewed) : 0;
  const threads = tutoring && guidanceThreads(tutoring, viewedIndex, prompts);
  const selectedStep = threads?.selectedStep;
  const threadedIndices = new Set([
    ...(threads?.selectedTurns.map(turn => turn.index) ?? []),
    ...(threads?.otherThreads.flatMap(thread => thread.turns.map(turn => turn.index)) ?? []),
  ]);
  React.useLayoutEffect(() => {
    const panel = conversation.current;
    const latest = latestTurn.current;
    if (!panel || !latest) { anchoredTurn.current = ""; return; }
    if (anchoredTurn.current !== turnKey) {
      anchoredTurn.current = turnKey;
      followConversation.current = true;
      // A follow-up under a step has nested offset parents; scroll within the pane.
      panel.scrollTop += latest.getBoundingClientRect().top - panel.getBoundingClientRect().top;
    } else if (followConversation.current && savedPrompts[savedPrompts.length - 1]?.response?.text) {
      // A step thread can be above older, unthreaded checkpoints in the pane.
      panel.scrollTop += Math.max(0, latest.getBoundingClientRect().bottom - panel.getBoundingClientRect().bottom);
    }
  }, [turnKey, view, savedPrompts]);
  React.useLayoutEffect(() => {
    if (!returnTarget) return;
    if (returnTarget.projectId !== scope) { setReturnTarget(null); return; }
    if (!tutoring || !conversation.current || view !== "prompt") return;
    const step = resolveTutoringStep(tutoring, returnTarget.stepId);
    if (!step) { setReturnTarget(null); return; }
    let destination: HTMLElement | null | undefined;
    if (step.superseded) {
      const archive = Array.from(conversation.current.querySelectorAll<HTMLElement>("[data-archived-step]")).find(node => node.dataset.archivedStep === step.id);
      const details = archive?.closest("details");
      if (details instanceof HTMLDetailsElement) details.open = true;
      destination = archive;
    } else if (step.planIndex !== tutoring.activePlan) {
      const history = conversation.current.querySelector<HTMLElement>(`[data-history-plan="${step.planIndex}"] details`);
      if (history instanceof HTMLDetailsElement) history.open = true;
      destination = history?.querySelector<HTMLElement>(`section[aria-label="Step ${step.number}"]`);
    } else if (step.id === selectedStep?.id) destination = guidanceHeading.current;
    if (!destination) return;
    if (!destination.matches("summary, [tabindex]")) destination.tabIndex = -1;
    destination.focus({ preventScroll: true });
    destination.scrollIntoView({ block: "nearest" });
    followConversation.current = false;
    setReturnTarget(null);
  }, [returnTarget, tutoring, scope, view, selectedStep?.id]);
  useEffect(() => {
    let live = true;
    setVisibleDiagram(null);
    if (!calloutCandidate || !calloutEventsReady) return;
    if (!settings.visualCallouts || view !== "prompt" || viewer || scope !== calloutCandidate.id || tutoring !== calloutCandidate.guidance || active?.latestScreenCaptureId !== calloutCandidate.capture.id) {
      setCalloutCandidate(null);
      return;
    }
    if (composerLocked) return;
    const placement = calloutController.placeSet(calloutCandidate.diagram, calloutCandidate.capture, () => live);
    const generation = calloutController.getGeneration();
    void placement.then(shown => {
      const keys = calloutController.getActiveKeys(generation);
      if (live && shown && keys.size) setVisibleDiagram({ generation, keys });
    });
    return () => { live = false; void calloutController.dismiss(); };
  }, [calloutCandidate, calloutEventsReady, settings, view, viewer, scope, tutoring, composerLocked, active?.latestScreenCaptureId]);
  function viewStep(index: number) {
    if (!scope || !plan) return;
    followConversation.current = false;
    update(previous => replaceProject(previous, scope, project => {
      let next = project.tutoring;
      if (!next || !Number.isInteger(index) || index < 0 || index > (hidingNextStep ? plan.completed - 1 : plan.completed)) return project;
      const current = next.activePlan === null ? undefined : next.plans[next.activePlan];
      if (!current || index === current.viewed) return project;
      let from = current.viewed;
      while (from !== index) {
        const delta = from < index ? 1 : -1;
        next = navigateTutoring(next, delta);
        from += delta;
      }
      return { ...project, tutoring: next };
    }));
  }
  function returnToStep(stepId: string) {
    if (!scope || !tutoring) return;
    const step = resolveTutoringStep(tutoring, stepId);
    if (!step) return;
    if (!step.superseded && step.planIndex === tutoring.activePlan) viewStep(step.stepIndex);
    setReturnTarget({ projectId: scope, stepId });
  }
  async function doneStep() {
    if (!scope || !plan || !tutoring || composerLocked || busyRef.current || committingTurn.current || runs.current.has(scope) || flush.isClosing()) return;
    setCalloutCandidate(null);
    if (plan.viewed !== plan.completed || plan.completed >= tutoringSteps(plan).length) return;
    setSavingStep(scope);
    try {
      const saved = await withTurnStorage(new AbortController().signal, async previous => {
        const current = previous.projects.find(project => project.id === scope);
        if (current?.tutoring !== tutoring || previous.activeProjectId !== scope) return false;
        const next = replaceProject(previous, scope, project => ({ ...project, tutoring: completeTutoringStep(tutoring), pendingPostDoneCheck: true, postDoneCheckInterrupted: false }));
        if (!await flush.commit(next, true)) return false;
        publish(next);
        setError(message => message.startsWith("Step progress could not be saved.") ? "" : message);
        return true;
      });
      if (!saved) { setError("Step progress could not be saved. Press Done to try again."); return; }
      void runScreenCheck(scope, true);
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
  async function persistTurn(source: string | null, id: string, prompt: ProjectPrompt, signal: AbortSignal, preserveDraft = false) {
    return withTurnStorage(signal, async previous => {
      if (source && !previous.projects.some(project => project.id === source) && !previous.pendingFirst?.some(entry => entry.id === source)) return false;
      const started = beginTurn(previous, source, id, prompt);
      const next = replaceProject(started, id, project => {
        const original = preserveDraft ? previous.projects.find(item => item.id === id) : undefined;
        const copy = original ? { ...project, draft: original.draft, draftAttachments: original.draftAttachments, draftStepId: original.draftStepId } : project;
        return recordTurnEvidence(copy, prompt);
      });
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
  function errorFor(id: string, message: string) {
    if (stateRef.current?.activeProjectId === id) setError(message);
  }
  function keepAnalysisRetry(id: string, capture: CaptureAttachment | undefined) {
    setPostDoneRetries(previous => {
      const next = { ...previous };
      if (capture) next[id] = capture;
      else delete next[id];
      return next;
    });
  }
  async function continueAfterCheck(id: string) {
    try {
      const saved = await withTurnStorage(new AbortController().signal, async previous => {
        if (!previous.projects.some(project => project.id === id && project.pendingPostDoneCheck)) return true;
        const next = replaceProject(previous, id, project => ({ ...project, pendingPostDoneCheck: false }));
        if (!await flush.commit(next, true)) return false;
        publish(next);
        return true;
      });
      if (saved) keepAnalysisRetry(id, undefined);
      else errorFor(id, "The screen check could not be finalized; your completed progress is saved. Try continuing again or restart.");
    } catch { /* A close or deletion supersedes the check; recovery clears any durable pending flag. */ }
  }
  async function persistScreenCheck(id: string, capture: CaptureAttachment, signal: AbortSignal) {
    return withTurnStorage(signal, async previous => {
      if (!previous.projects.some(project => project.id === id)) return false;
      const next = replaceProject(previous, id, project => {
        const copy = { ...project };
        recordScreenCheck(copy, capture);
        return copy;
      });
      if (!await flush.commit(next, true)) return false;
      publish(next);
      return true;
    });
  }
  async function takeScreen(projectId: string | null, signal: AbortSignal) {
    signal.throwIfAborted();
    const capture = await invoke<(CaptureAttachment & { flashWarning?: string }) | null>("automatic_capture", { projectId, disabledMonitorIds: captureSettingsRef.current.disabledMonitorIds });
    signal.throwIfAborted();
    if (!capture) return null;
    const { flashWarning, ...attachment } = capture;
    if (flashWarning && stateRef.current?.activeProjectId === projectId) {
      setError("The screen was captured, but the capture flash could not be shown or cleared as expected.");
    }
    return attachment;
  }
  async function runScreenCheck(id: string, postDone: boolean, retry?: CaptureAttachment, requestedStepId?: string) {
    if (runs.current.has(id) || flush.isClosing()) return;
    const control = new AbortController();
    runs.current.set(id, control);
    markActivity(id, { preparing: true });
    if (stateRef.current?.activeProjectId === id) { setError(""); setCalloutCandidate(null); }
    let savedCapture = retry;
    let holdForRetry = false;
    try {
      if (!await invoke<boolean>("ai_key_status")) throw new Error(missingKeyMessage);
      control.signal.throwIfAborted();
      const current = stateRef.current?.projects.find(project => project.id === id);
      if (!current?.tutoring) return;
      const progress = current.tutoring;
      const plan = progress.activePlan === null ? undefined : progress.plans[progress.activePlan];
      const stepId = requestedStepId ?? selectedGuidanceStep(progress, postDone ? (plan?.completed ?? 0) - 1 : plan?.viewed ?? -1)?.id;
      if (postDone && !retry) {
        const decision = await decideScreen({ phase: "post_done", prompt: "The user marked the current step done.", context: screenDecisionContext(current), hasScreenshot: !!latestScreenCapture(current), suppressFreshProject: true }, aiOptions, { signal: control.signal }, requestOpenAi);
        control.signal.throwIfAborted();
        if (decision.kind !== "agent_capture") return;
        if (!captureSettingsRef.current.automaticCapture) {
          const permission = await askCapturePermission(id, control.signal);
          if (permission !== "allow") {
            errorFor(id, "Continuing without a new screen check; the completed step has not been visually verified.");
            return;
          }
        }
      }
      if (!savedCapture) {
        markActivity(id, { capturingScreen: true });
        const capture = await takeScreen(id, control.signal);
        if (!capture) throw new Error("A screen check could not capture an enabled monitor.");
        if (!await persistScreenCheck(id, capture, control.signal)) throw new Error("The screen check could not be saved.");
        savedCapture = capture;
      }
      control.signal.throwIfAborted();
      const success = await send({ id, capture: savedCapture, control, postDone, stepId, reused: !!retry });
      if (!success && postDone && !control.signal.aborted) holdForRetry = true;
    } catch (error) {
      if (!control.signal.aborted) {
        errorFor(id, (postDone && !savedCapture ? "Continuing without screen verification. " : "") + aiError(error));
        holdForRetry = postDone && !!savedCapture;
      }
    } finally {
      if (holdForRetry && savedCapture && stateRef.current?.projects.some(project => project.id === id)) keepAnalysisRetry(id, savedCapture);
      else if (postDone) await continueAfterCheck(id);
      if (runs.current.get(id) === control) runs.current.delete(id);
      markActivity(id, null);
    }
  }
  function askCapturePermission(id: string, signal: AbortSignal): Promise<"allow" | "decline" | "cancel"> {
    return new Promise(resolve => {
      let settled = false;
      const finish = (choice: "allow" | "decline" | "cancel") => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", abort);
        setCaptureChoices(previous => { const next = { ...previous }; delete next[id]; return next; });
        resolve(choice);
      };
      const abort = () => finish("cancel");
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) { finish("cancel"); return; }
      setCaptureChoices(previous => ({ ...previous, [id]: { dismissed: false, resolve: finish } }));
    });
  }
  function askFreshProject(id: string, reason: string, blankAtChoice: ProjectState, signal: AbortSignal): Promise<FreshProjectDecision> {
    return new Promise(resolve => {
      const finish = (choice: FreshProjectDecision) => {
        signal.removeEventListener("abort", abort);
        setFreshChoices(previous => { const next = { ...previous }; delete next[id]; return next; });
        resolve(choice);
      };
      const abort = () => finish("stay");
      if (signal.aborted) { abort(); return; }
      signal.addEventListener("abort", abort, { once: true });
      setFreshChoices(previous => ({ ...previous, [id]: { reason, blankAtChoice, resolve: finish } }));
    });
  }
  async function transferFreshProject(id: string, prompt: ProjectPrompt, blankAtChoice: ProjectState, choice: FreshProjectDecision, signal: AbortSignal) {
    // Store the source before reading scoped native images, without answering it in this project.
    const retained = await withTurnStorage(signal, async previous => {
      if (!previous.projects.some(project => project.id === id)) return false;
      const next = replaceProject(previous, id, project => {
        const redirected = { ...prompt, redirectedToFreshProject: true };
        return recordTurnEvidence({ ...project, prompts: [...project.prompts, redirected] }, redirected);
      });
      if (!await flush.commit(next, true)) return false;
      publish(next);
      return true;
    });
    if (!retained) throw new Error("The request could not be retained in the current project.");
    const copied = choice === "transfer" ? await copyFreshProjectAttachments(prompt, captureId => invoke<string>("copy_capture_to_blank", { projectId: id, id: captureId }), signal) : undefined;
    await withTurnStorage(signal, async previous => {
      // Do not replace a blank composer which is already submitting another request.
      if (copied && blankRun.current) throw new Error("The New Project draft is currently submitting. The request remains in the original project.");
      // Do not steal the active view if the user switched projects during native copying.
      const next = openFreshProject(previous, blankAtChoice, copied && { text: prompt.text, attachments: copied });
      if (!await flush.commit(previous.activeProjectId === id ? next : { ...next, activeProjectId: previous.activeProjectId }, true)) throw new Error("The New Project draft could not be saved. The request remains in the original project.");
      publish(previous.activeProjectId === id ? next : { ...next, activeProjectId: previous.activeProjectId });
      if (previous.activeProjectId === id) setView("prompt");
    });
  }
  async function send(check?: ScreenAnalysis): Promise<boolean> {
    if (!check && (!stateRef.current || busyRef.current || committingTurn.current || flush.isClosing() || composerLocked || !draft.trim() || (!scope && blankRun.current))) return false;
    const source = check?.id ?? scope;
    const id = source ?? crypto.randomUUID();
    const origin = stateRef.current?.projects.find(project => project.id === id);
    if (check ? runs.current.get(id) !== check.control || !origin?.tutoring : runs.current.has(id)) return false;
    const control = check?.control ?? new AbortController();
    if (!check) {
      runs.current.set(id, control);
      if (!source) blankRun.current = id;
      setError("");
      setCalloutCandidate(null);
    }
    const checkPrompt = check?.postDone
      ? "The user marked the previous step Done. Assess whether the visible result of that step is on track for the task. Do not mark further steps complete or add work to a completed task."
      : "Please check my screen against the current task and relevant guidance. Assess whether the visible work is on track so far.";
    const stepId = !check ? origin?.draftStepId ?? selectedStep?.id : undefined;
    let prompt: ProjectPrompt = { text: check ? checkPrompt : draft, attachments: check ? [check.capture] : attachments, ...(stepId ? { stepId } : {}),
      ...(check ? { screenCheck: true, screenCheckCaptureId: check.capture.id, screenCheckPhase: check.postDone ? "post_done" : "manual", screenCheckStepId: check.stepId } : {}), submittedAt: new Date().toISOString() };
    const lastPrompt = origin?.prompts[origin.prompts.length - 1];
    const interrupted = lastPrompt?.response?.status === "interrupted" && lastPrompt.text === prompt.text ? lastPrompt : undefined;
    const retryPrompt = !check ? interrupted ?? pending?.prompt : undefined;
    const retryCapture = retryPrompt?.screenCheckCaptureId && prompt.attachments?.find(item => item.id === retryPrompt.screenCheckCaptureId);
    if (retryCapture) prompt = { ...prompt, screenCheckCaptureId: retryCapture.id, screenCheckPhase: retryPrompt?.screenCheckPhase, screenCheckStepId: retryPrompt?.screenCheckStepId };
    let captureNotice = "";
    let onlyChecking = !!check || (!!retryCapture && retryPrompt?.screenCheckPhase === "user_request");
    const options = aiOptions;
    const tutoringMode = !origin || !!origin.tutoring;
    markActivity(id, { preview: prompt, capturingScreen: false });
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
      if (tutoringMode && !check && !retryCapture) {
        markActivity(id, { preparing: true });
        const shiftKey = prompt.text.trim().toLowerCase().replace(/\s+/g, " ").slice(0, 1000);
        const declined = origin?.declinedProjectShifts ?? [];
        const context = screenDecisionContext(origin, prompt.attachments?.length);
        const decision = await decideScreen({ phase: "user_prompt", prompt: prompt.text, context, hasScreenshot: !!prompt.attachments?.length || (!!origin && !!latestScreenCapture(origin)), suppressFreshProject: !origin || declined.includes(shiftKey) }, options, { signal: control.signal }, requestOpenAi).catch(() => {
          control.signal.throwIfAborted();
          captureNotice = "\n\nScreen-check planning failed and no fresh screenshot was taken. Do not claim to see the current screen.";
          if (stateRef.current?.activeProjectId === source) setError("TutorPoint could not decide whether to check the screen. Continuing without a new capture.");
          return { kind: "continue" } as const;
        });
        control.signal.throwIfAborted();
        if (decision.kind === "fresh_project" && origin) {
          const blankAtChoice = stateRef.current!;
          const choice = await askFreshProject(id, decision.explanation, blankAtChoice, control.signal);
          control.signal.throwIfAborted();
          if (choice !== "stay") {
            await transferFreshProject(id, prompt, blankAtChoice, choice, control.signal);
            return true;
          }
          fromRequest(previous => replaceProject(previous, id, project => ({ ...project, declinedProjectShifts: [...new Set([...(project.declinedProjectShifts ?? []), shiftKey])].slice(-12) })));
        }
        if (decision.kind === "clarify_capture") {
          onlyChecking = true;
          captureNotice = "\n\nNo screen capture was authorized. If the user meant to request a fresh screen check, first ask them to confirm what they want checked; do not assume a fresh image exists.";
        }
        if (decision.kind === "agent_capture" || decision.kind === "user_capture") {
          const screenCheckPhase = decision.kind === "user_capture" ? "user_request" : "agent";
          onlyChecking = screenCheckPhase === "user_request";
          const permission = decision.kind === "user_capture" || captureSettingsRef.current.automaticCapture ? "allow" : await askCapturePermission(id, control.signal);
          if (permission === "cancel") { control.abort(); control.signal.throwIfAborted(); }
          if (permission === "decline") captureNotice = "\n\nThe user declined a new screen capture. Do not claim to have seen the current screen; explain any inability to verify.";
          else {
            try {
              const captured = await takeScreen(source, control.signal);
              if (captured) {
                const saved = origin ? await persistScreenCheck(id, captured, control.signal) : await withTurnStorage(control.signal, async previous => {
                  if (source && !previous.pendingFirst?.some(item => item.id === source)) return false;
                  const next: ProjectState = source ? { ...previous, pendingFirst: previous.pendingFirst?.map(item => item.id === source ? { ...item, prompt: { ...item.prompt, attachments: [...(item.prompt.attachments ?? []), captured], screenCheckCaptureId: captured.id, screenCheckPhase } } : item) } :
                    { ...previous, blankDraftAttachments: [...(previous.blankDraftAttachments ?? []), captured] };
                  if (!await flush.commit(next, true)) return false;
                  publish(next);
                  return true;
                });
                if (!saved) throw new Error("The screen check could not be saved.");
                prompt = { ...prompt, attachments: [...(prompt.attachments ?? []), captured], screenCheckCaptureId: captured.id,
                  screenCheckPhase, screenCheckStepId: prompt.stepId };
              } else {
                captureNotice = "\n\nA new screen capture was unavailable. Do not claim to have seen the current screen.";
                if (stateRef.current?.activeProjectId === source) setError("No screen capture was available; continuing without new screen evidence.");
              }
            } catch (error) {
              if (control.signal.aborted) throw error;
              captureNotice = "\n\nA new screen capture failed. Do not claim to have seen the current screen.";
              if (stateRef.current?.activeProjectId === source) setError("The screen check failed; continuing without new screen evidence.");
            }
          }
        }
        markActivity(id, { preparing: false });
      }
      if (!tutoringMode && settings.automaticCapture) {
        const available = await invoke<CaptureMonitor[]>("list_capture_monitors").catch(() => { throw new Error("Monitors could not be loaded. Please try again."); });
        control.signal.throwIfAborted();
        if (!available.some(monitor => !settings.disabledMonitorIds.includes(monitor.id))) throw new Error("No enabled monitor is available. Enable a connected monitor in Settings or turn off automatic capture.");
      }
      const existing = stateRef.current?.projects.find(project => project.id === id);
      const historical = tutoringMode && existing && latestScreenCapture(existing);
      const priorEvidence = !prompt.attachments?.length && historical ? [historical] : [];
      const images = await prepareImages(source, prompt.attachments ?? [], control.signal);
      if (priorEvidence.length) {
        try { for (const [key, data] of await prepareImages(source, priorEvidence, control.signal)) images.set(key, data); }
        catch (error) { if (control.signal.aborted) throw error; }
      }
      control.signal.throwIfAborted();
      // Include the latest relevant evidence even if it fell out of the model's compacted context.
      // It is deliberately not eligible for a callout unless supplied by this turn.
      const evidence = prompt.attachments?.length ? prompt.attachments : priorEvidence.filter(item => images.has(item.id));
      const historicalNote = !prompt.attachments?.length && evidence.length ? "\n\nThe attachment is an earlier capture, for historical reference only; do not treat it as the current screen." : "";
      const checkEvidence = prompt.screenCheckCaptureId && evidence.find(attachment => attachment.id === prompt.screenCheckCaptureId);
      const referenceId = prompt.screenCheckStepId ?? prompt.stepId;
      const followup = referenceId && existing?.tutoring && resolveTutoringStep(existing.tutoring, referenceId);
      const verification = !checkEvidence ? "" : `\n\nThe image with captureId ${JSON.stringify(checkEvidence.id)} is evidence from a screen check.${check?.reused || retryCapture ? " This is a retry of the saved capture, not a view of the live screen." : ""} If there is prior work or a step to assess, first say what looks on track or what appears wrong, and identify what cannot be verified. Do not infer success or failure from missing evidence. If the check is at the start, establish the visible starting state. Only suggest or revise guidance as appropriate; locating controls is secondary and not a substitute for verification.${onlyChecking ? " This is a check, not a request to start a new plan or add work to a completed task." : ""}`;
      const user = makeUserItem(prompt.text + captureNotice + historicalNote + verification, evidence);
      validateImageBudget(materialize([user], images));
      submitted = await persistTurn(source, id, prompt, control.signal, !!check);
      if (!submitted) throw new Error("Your draft could not be submitted to local storage. Please retry before sending.");
      control.signal.throwIfAborted();
      const currentProject = stateRef.current?.projects.find(project => project.id === id) ?? origin;
      const history = contextFor(currentProject, options.model);
      const ids = usedCaptureIds(history.items);
      if (ids.size && currentProject) {
        const previous = [...new Map([...currentProject.prompts.flatMap(item => item.attachments ?? []), ...(currentProject.screenChecks ?? [])].filter(c => ids.has(c.id) && !images.has(c.id)).map(c => [c.id, c])).values()];
        try {
          for (const [key, value] of await prepareImages(currentProject.id, previous, control.signal)) images.set(key, value);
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
        ? await streamTutoringAnswer(options, history.items, user, images, history.inputTokens, turn, followup ? JSON.stringify({ guidance: tutoringContext(currentProject?.tutoring), followupTo: { number: followup.number, instruction: followup.instruction.slice(0, 3000), superseded: followup.superseded } }) : tutoringContext(currentProject?.tutoring), undefined,
          directive => {
            const progress = currentProject?.tutoring ?? emptyTutoring();
            const index = Math.max(0, (currentProject?.prompts.length ?? 1) - 1);
            if (onlyChecking && (directive.kind !== "revise" || !checkEvidence)) throw new Error("A screen check may only adapt an unfinished plan when screen evidence is available.");
            if (directive.kind === "revise" || directive.kind === "pivot") reviseTutoring(progress, { overview: directive.kind === "pivot" ? directive.overview : directive.explanation, steps: directive.steps }, index, !currentProject?.pendingPostDoneCheck);
            else applyTutoring(progress, directive, index);
          })
        : await streamAnswer(options, history.items, user, images, history.inputTokens, turn);
      control.signal.throwIfAborted();
      checkpoint();
      return await withTurnStorage(control.signal, async previous => {
        const { completed, titlePrompt } = finishTurn(previous, id, answer, options.model);
        if (completed === previous) return false;
        const next = check?.postDone ? replaceProject(completed, id, project => ({ ...project, pendingPostDoneCheck: false })) : completed;
        if (!await flush.commit(next, true)) throw new Error("TutorPoint could not save the response. Your request can be retried.");
        if (control.signal.aborted) {
          const interrupted = updateTurn(previous, id, text, { error: stoppedMessage });
          if (!await flush.commit(interrupted, true)) flush.update(interrupted);
          publish(interrupted);
          return false;
        }
        publish(next);
        const project = next.projects.find(item => item.id === id);
        const single = answer.callout;
        const diagram = answer.diagram ?? (single && { captureId: single.captureId, parts: [{ key: "part-1", label: single.label, confidence: single.confidence, rect: single.rect }] });
        const fresh = diagram && prompt.attachments?.find(item => item.id === diagram.captureId);
        if (diagram && fresh && project?.latestScreenCaptureId === fresh.id && next.activeProjectId === id && captureSettingsRef.current.visualCallouts) {
          setCalloutCandidate({ id, capture: fresh, diagram, guidance: project.tutoring });
        }
        if (titlePrompt !== undefined) void requestTitle(id, titlePrompt, loadAiOptions());
        return true;
      });
    } catch (error) {
      if (submitted) fromRequest(previous => updateTurn(previous, id, text, { error: control.signal.aborted ? stoppedMessage : aiError(error) }));
      else if (!control.signal.aborted && !flush.isClosing() && (stateRef.current?.activeProjectId === source || stateRef.current?.activeProjectId === id)) setError(aiError(error));
      return false;
    } finally {
      if (timer) clearTimeout(timer);
      partialCheckpoints.current.delete(id);
      if (!check) {
        if (runs.current.get(id) === control) runs.current.delete(id);
        if (blankRun.current === id) blankRun.current = null;
        markActivity(id, null);
      }
    }
  }
  function checkScreen() {
    if (scope && active?.tutoring && !composerLocked && !busyRef.current && !committingTurn.current) void runScreenCheck(scope, false, undefined, selectedStep?.id);
  }
  async function confirmDelete(projectId: string) {
    const previous = stateRef.current;
    if (!previous || busyRef.current || committingTurn.current) return;
    const next = { ...previous, projects: previous.projects.filter(project => project.id !== projectId), pendingFirst: previous.pendingFirst?.filter(entry => entry.id !== projectId), activeProjectId: previous.activeProjectId === projectId ? null : previous.activeProjectId };
    setBusyState(true);
    runs.current.get(projectId)?.abort();
    titles.current.get(projectId)?.abort();
    try {
      if (await flush.commit(next)) { stateRef.current = next; setState(next); keepAnalysisRetry(projectId, undefined); if (previous.activeProjectId === projectId) setView("prompt"); setDeleting(null); }
      else setError("Project could not be deleted. Please try again.");
    } finally { setBusyState(false); }
  }
  const entries = [
    ...(state?.projects ?? []).map(project => ({ id: project.id, name: project.name, time: ([...project.prompts].reverse().find(prompt => !prompt.screenCheck) ?? project.prompts[0]).submittedAt, failed: false, project: true })),
    ...(state?.pendingFirst ?? []).map(entry => ({ id: entry.id, name: entry.prompt.text.trim() || "Untitled request", time: entry.prompt.submittedAt, failed: entry.status === "failed", project: false })),
  ];
  const listed = entries.filter(project => project.name.toLowerCase().includes(search.toLowerCase())).sort((a, b) => b.time.localeCompare(a.time));
  const deleteProject = entries.find(project => project.id === deleting);

  function turnBody(prompt: ProjectPrompt, index: number, hideResponseText = false) {
    const latest = index === prompts.length - 1;
    const errorKey = `${scope}:${index}:${prompt.submittedAt}`;
    const response = prompt.response;
    const step = prompt.stepId && tutoring ? resolveTutoringStep(tutoring, prompt.stepId) : undefined;
    const capture = prompt.attachments?.find(item => item.id === prompt.screenCheckCaptureId) ?? (prompt.screenCheck ? prompt.attachments?.[0] : undefined);
    const isCheck = !!prompt.screenCheck || !!capture;
    const retryCheck = !!capture && prompt.screenCheckPhase === "manual" && response?.status === "interrupted" && latest && !!scope && active?.latestScreenCaptureId === capture.id;
    const generating = latest && !!currentActivity && (!response?.text || currentActivity.searching || currentActivity.stopping || currentActivity.preparing);
    return <>
      {!prompt.screenCheck && <div className="conversation-prompt"><p>{prompt.text}</p><div className="submitted-captures">{(prompt.attachments ?? []).filter(item => item.id !== capture?.id).map((attachment, number) => <button key={attachment.id} aria-label={`View submitted screenshot ${number + 1}`} onClick={event => openViewer(attachment, scope, event.currentTarget)}><CaptureImage attachment={attachment} projectId={scope} onError={imageError} /></button>)}</div></div>}
      {isCheck && <ScreenCheckEntry status={response?.status === "complete" ? "saved" : response?.status === "interrupted" ? "failed" : "pending"}
        thumbnail={capture && <button type="button" aria-label="View screen-check screenshot" onClick={event => openViewer(capture, scope, event.currentTarget)}><CaptureImage attachment={capture} projectId={scope} onError={imageError} /></button>} />}
      {prompt.redirectedToFreshProject && <small>Kept here as part of the project history, without answering.</small>}
      {generating && (!isCheck || currentActivity.stopping || currentActivity.searching) && <div className="response-progress" role="status"><span className="ai-spinner" aria-hidden="true" /><span>{currentActivity.stopping ? "Stopping response…" : currentActivity.searching ? "Searching the web…" : currentActivity.preparing ? "Preparing guidance…" : "Generating response…"}</span></div>}
      {response && (response.text || response.status === "interrupted") && <article className="conversation-answer" aria-label="TutorPoint response">
        {response.text && !hideResponseText && <AssistantMarkdown text={response.text} citations={response.citations} />}
        {response.status === "interrupted" && <div className="response-failed"><small>{response.text ? "Interrupted" : "Response did not complete"}</small>
          {response.error && !dismissedErrors.has(errorKey) && <DismissibleError message={response.error} onDismiss={() => dismissError(errorKey)} />}
        </div>}
        {step && response.status === "complete" && response.text && <ReturnToStep stepNumber={step.number} onReturn={() => returnToStep(step.id)} />}
      </article>}
      {retryCheck && scope && <button type="button" className="dismiss-callout" disabled={composerLocked} onClick={() => void runScreenCheck(scope, false, capture, prompt.screenCheckStepId)}>Retry screen analysis</button>}
    </>;
  }
  function threadTurn(prompt: ProjectPrompt, index: number, isCurrent: boolean) {
    return <section className="conversation-turn" key={`${index}:${prompt.submittedAt}`} ref={isCurrent && index === prompts.length - 1 ? latestTurn : undefined}>
      {turnBody(prompt, index)}
    </section>;
  }

  return <main className="glass" inert={closing || busy}>
    {edges.map(edge => <div key={edge} className={`resize resize-${edge}`} onMouseDown={event => { if (event.button === 0) void appWindow.startResizeDragging(edge); }} />)}
    <header className="titlebar" onMouseDown={event => startHeaderDrag(event, () => void appWindow.startDragging())}><span className="app-title">TutorPoint{Object.keys(activity).length > 0 && <Spinner label="Generating a response" />}</span><div className="window-controls"><AlwaysOnTopToggle /><button aria-label="Minimize" onClick={() => void appWindow.minimize()}>−</button><button aria-label="Close" disabled={!closeReady} onClick={() => void appWindow.close()}>×</button></div></header>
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
      {active?.postDoneCheckInterrupted && <DismissibleError message="The screen check was interrupted when TutorPoint closed. Your progress was saved; continue with the prepared guidance without a new capture." onDismiss={() => update(previous => replaceProject(previous, active.id, project => ({ ...project, postDoneCheckInterrupted: false })))} />}
      <div className={`work-area${hasConversation ? " work-area--conversation" : ""}`} ref={workArea}>
        {hasConversation && <div className="conversation" aria-label="Conversation" tabIndex={0} ref={conversation} onScroll={() => {
          const panel = conversation.current;
          if (panel && latestTurn.current) {
            const bounds = panel.getBoundingClientRect();
            const turn = latestTurn.current.getBoundingClientRect();
            followConversation.current = turn.top <= bounds.bottom && turn.bottom - bounds.bottom < 48;
          }
        }}>{!!active?.screenChecks?.length && <details className="tutoring-history">
          <summary>Screen-check history ({active.screenChecks.length})</summary>
          <div className="submitted-captures">{[...active.screenChecks].reverse().map((attachment, index) => <button key={attachment.id} aria-label={`View screen check ${active.screenChecks!.length - index}`} onClick={event => openViewer(attachment, active.id, event.currentTarget)}><CaptureImage attachment={attachment} projectId={active.id} onError={imageError} /></button>)}</div>
        </details>}
        {!!threads?.otherThreads.length && <details className="tutoring-history">
          <summary>Other step follow-ups</summary>
          {threads.otherThreads.map(({ step, turns }) => <GuidanceThread key={step.id} stepNumber={step.number}>
            {turns.map(turn => threadTurn(turn.prompt, turn.index, false))}
          </GuidanceThread>)}
        </details>}
        {prompts.map((prompt, index) => {
          const historicalIndex = tutoring?.plans.findIndex(item => item !== plan && item.groups[0].promptIndex === index) ?? -1;
          const historical = tutoring?.plans[historicalIndex];
          const historicalSteps = historical ? tutoringSteps(historical) : [];
          const isPlanAnchor = !!plan && planAnchor === index;
          const steps = isPlanAnchor ? tutoringSteps(plan) : [];
          const archives = tutoring?.plans.flatMap((item, planIndex) => (item.revisions ?? []).flatMap((group, revisionIndex) =>
            group.promptIndex === index ? [{ group, key: `${planIndex}:${revisionIndex}`, revisionIndex }] : [])) ?? [];
          const threaded = threadedIndices.has(index);
          if (threaded && !historical && !isPlanAnchor && !archives.length) return null;
          return <section className="conversation-turn" key={`${index}:${prompt.submittedAt}`} ref={!threaded && index === prompts.length - 1 ? latestTurn : undefined}>
            {!threaded && turnBody(prompt, index, !!historical)}
            {historical && <div data-history-plan={historicalIndex}><HistoricalTutoringPlan overview={historical.overview} steps={historicalSteps.map(text => ({ text }))} presentedCount={historical.completed} completed={historical.completed === historicalSteps.length} /></div>}
            {archives.map(({ group, key, revisionIndex }) => <SupersededTutoringGuidance key={key} overview={group.overview} steps={group.steps.map(text => ({ text }))} stepIds={group.steps.map((_, stepIndex) => archivedTutoringStepId(group, revisionIndex, stepIndex))} />)}
            {isPlanAnchor && <>
              {threaded && prompt.response?.text && <AssistantMarkdown text={prompt.response.text} citations={prompt.response.citations} />}
              <TutoringGuidance headingRef={guidanceHeading} steps={steps.map(text => ({ text }))} viewedIndex={viewedIndex} presentedCount={hidingNextStep ? plan.completed : Math.min(steps.length, plan.completed + 1)} completed={planComplete} doneDisabled={composerLocked || savingStep === scope} onViewStep={viewStep} onDone={() => void doneStep()} />
              {selectedStep && !!threads?.selectedTurns.length && <GuidanceThread key={selectedStep.id} stepNumber={selectedStep.number} defaultOpen>
                {threads.selectedTurns.map(turn => threadTurn(turn.prompt, turn.index, true))}
              </GuidanceThread>}
            </>}
          </section>;
        })}</div>}
        {currentActivity?.capturingScreen && <ScreenCheckEntry status="pending" />}
        {pending?.status === "failed" && <div className="response-failed pending-error"><small>Response did not complete</small>{pending.error && !dismissedErrors.has(`${pending.id}:${pending.prompt.submittedAt}`) && <DismissibleError message={pending.error} onDismiss={() => dismissError(`${pending.id}:${pending.prompt.submittedAt}`)} />}</div>}
        {active?.pendingPostDoneCheck && !currentActivity && savingStep !== scope && <section className="screen-check-recovery" aria-label="Screen-check recovery">
          <p role="status">{postDoneRetries[active.id] ? "The checkpoint is saved, but analysis did not finish. Your progress is unchanged." : "Your progress is saved. Continue without the pending check."}</p>
          {postDoneRetries[active.id] && <button type="button" onClick={() => void runScreenCheck(active.id, true, postDoneRetries[active.id])}>Retry screen analysis</button>}
          <button type="button" onClick={() => void continueAfterCheck(active.id)}>Continue without analysis</button>
        </section>}
        {visibleDiagram && calloutCandidate && <details className="diagram-controls">
          <summary>Dismiss highlights</summary>
          {calloutCandidate.diagram.parts.map((part, index) => visibleDiagram.keys.has(part.key) && <button key={part.key} type="button" className="dismiss-callout" onClick={() => void calloutController.closeItem(visibleDiagram.generation, part.key)}>Dismiss highlight {index + 1}: {part.label}</button>)}
          {visibleDiagram.keys.size > 1 && <button type="button" className="dismiss-callout" onClick={() => { setCalloutCandidate(null); setVisibleDiagram(null); }}>Dismiss all highlights</button>}
        </details>}
        <section className="prompt" aria-label="Task prompt">
          <textarea ref={textarea} rows={1} aria-label="Describe your task" placeholder={currentActivity ? "" : "Describe what you'd like to do..."} value={currentActivity ? "" : draft} disabled={!state || composerLocked} onChange={event => setDraft(event.target.value)} onKeyDown={event => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send(); } }} />
          <div className="draft-captures">{attachments.map((attachment, index) => <div className="draft-capture" key={attachment.id}><button aria-label={`View screenshot ${index + 1}`} onClick={event => openViewer(attachment, scope, event.currentTarget)}><CaptureImage attachment={attachment} projectId={scope} onError={imageError} showBoundary={false} /><span>{index + 1}</span></button><button className="round-icon remove-capture" aria-label={`Remove screenshot ${index + 1}`} disabled={composerLocked} onClick={() => void removeAttachment(attachment.id)}><CloseIcon /></button></div>)}</div>
          <div className="composer-actions">
            <div className="capture-actions">
              <button className="select-capture" aria-label="Select screen region" disabled={!state || composerLocked} onClick={() => void selectRegion()}>▧</button>
              {active?.tutoring && <ScreenCheckButton disabled={composerLocked || savingStep === scope} onClick={checkScreen} />}
            </div>
            <button className="round-icon action-icon send" type="button" aria-label={currentActivity ? "Stop response" : "Send task"} disabled={currentActivity ? currentActivity.stopping : !state || composerLocked || !draft.trim()} onClick={() => { if (currentActivity && runId) stopRun(runId); else void send(); }}>{currentActivity ? <StopIcon /> : <ArrowIcon />}</button>
          </div>
        </section>
      </div>
    </>}
    <nav className="footer" aria-label="Projects and settings"><button disabled={!state} onClick={() => { setView("projects"); setMenu(null); }}>▱ &nbsp; Projects</button><button onClick={() => { setView("settings"); void refreshMonitors(); }}>⚙ &nbsp; Settings</button><button disabled={!state} onClick={() => { update(previous => ({ ...previous, activeProjectId: null })); setView("prompt"); setMenu(null); setError(""); }}>＋ &nbsp; New Project</button></nav>
    {runId && freshChoices[runId] && view === "prompt" && <DecisionDialog label="New project suggestion" onDismiss={() => freshChoices[runId]?.resolve("stay")}><FreshProjectSuggestion reason={freshChoices[runId].reason} hasBlankDraft={hasBlankDraft(freshChoices[runId].blankAtChoice)} onDecision={choice => freshChoices[runId]?.resolve(choice)} /></DecisionDialog>}
    {runId && captureChoices[runId]?.dismissed && view === "prompt" && <div role="status">Screen check permission is waiting. <button onClick={() => setCaptureChoices(previous => ({ ...previous, [runId]: { ...previous[runId], dismissed: false } }))}>Review permission</button> <button onClick={() => captureChoices[runId]?.resolve("cancel")}>Cancel pending action</button></div>}
    {runId && captureChoices[runId] && !captureChoices[runId].dismissed && view === "prompt" && <DecisionDialog label="Screen check permission" onDismiss={() => setCaptureChoices(previous => ({ ...previous, [runId]: { ...previous[runId], dismissed: true } }))}>
      <h2>Allow a screen check?</h2><p>TutorPoint would like to capture enabled monitors once to help with this request.</p>
      <div className="capture-decision-actions"><button onClick={() => captureChoices[runId]?.resolve("allow")}>Allow once</button><button onClick={() => captureChoices[runId]?.resolve("decline")}>Continue without capture</button><button onClick={() => setCaptureChoices(previous => ({ ...previous, [runId]: { ...previous[runId], dismissed: true } }))}>Dismiss</button><button onClick={() => captureChoices[runId]?.resolve("cancel")}>Cancel request</button></div>
    </DecisionDialog>}
    {viewer && <div className="dialog-backdrop"><div className="capture-viewer" role="dialog" aria-modal="true" aria-label="Screenshot viewer"><button className="round-icon" ref={viewerClose} aria-label="Close screenshot viewer" onClick={closeViewer}><CloseIcon /></button><CaptureImage attachment={viewer.attachment} projectId={viewer.projectId} onError={imageError} /></div></div>}
    {deleteProject && <div className="dialog-backdrop"><div className="dialog" role="dialog" aria-modal="true" aria-labelledby="delete-title"><h2 id="delete-title">Delete {deleteProject.name}?</h2><p>This deletion is permanent.</p><div><button onClick={() => setDeleting(null)}>Cancel</button><button onClick={() => void confirmDelete(deleteProject.id)}>Delete</button></div></div></div>}
  </main>;
}

createRoot(document.getElementById("root")!).render(<React.StrictMode><ProjectApp persistence={persistence} /></React.StrictMode>);
