import type { CaptureAttachment } from "./capture";
import type { TutoringCallout, TutoringDiagram } from "./tutoringProtocol";

/** Callouts are transient. Historical images and responses finishing in another project cannot place one. */
export function calloutIsEligible(
  callout: TutoringCallout,
  capture: CaptureAttachment | undefined,
  now = Date.now(),
): boolean {
  if (!capture || capture.id !== callout.captureId || callout.confidence < 0.85) return false;
  const age = now - capture.capturedAt;
  return Number.isFinite(age) && age >= 0 && age <= 90_000;
}

interface CalloutBackend {
  show(callout: TutoringCallout): Promise<boolean>;
  dismiss(): Promise<void>;
  showSet?(diagram: TutoringDiagram, generation: number): Promise<boolean>;
  closeItem?(generation: number, key: string): Promise<void>;
}

/** Serialize placement and dismissal so delayed native placement cannot survive newer guidance. */
export function createCalloutController(backend: CalloutBackend) {
  let generation = 0;
  let activeKeys = new Set<string>();
  let tail: Promise<unknown> = Promise.resolve();
  function enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = tail.then(operation);
    tail = result.catch(() => {});
    return result;
  }
  return {
    place(callout: TutoringCallout, capture: CaptureAttachment | undefined, stillRelevant: () => boolean): Promise<boolean> {
      const version = ++generation;
      activeKeys.clear();
      return enqueue(async () => {
        try {
          await backend.dismiss();
          if (version !== generation || !stillRelevant() || !calloutIsEligible(callout, capture)) return false;
          const shown = await backend.show(callout);
          if (version === generation && stillRelevant()) return shown;
          await backend.dismiss();
        } catch { /* Callouts are optional. Text guidance remains available. */ }
        return false;
      });
    },
    placeSet(diagram: TutoringDiagram, capture: CaptureAttachment | undefined, stillRelevant: () => boolean): Promise<boolean> {
      const version = ++generation;
      activeKeys.clear();
      return enqueue(async () => {
        try {
          await backend.dismiss();
          if (version !== generation || !stillRelevant() || !backend.showSet || !diagram.parts.length ||
              !diagram.parts.every(part => calloutIsEligible({ ...part, captureId: diagram.captureId }, capture))) return false;
          activeKeys = new Set(diagram.parts.map(part => part.key));
          const shown = await backend.showSet(diagram, version);
          if (version === generation && stillRelevant()) {
            if (!shown) activeKeys.clear();
            return shown && activeKeys.size > 0;
          }
          await backend.dismiss();
        } catch { /* Visual guidance is optional. */ }
        if (version === generation) activeKeys.clear();
        return false;
      });
    },
    getGeneration(): number { return generation; },
    getActiveKeys(eventGeneration: number): ReadonlySet<string> {
      return new Set(eventGeneration === generation ? activeKeys : []);
    },
    itemClosed(eventGeneration: number, key: string): boolean {
      return eventGeneration === generation && activeKeys.delete(key);
    },
    diagramDismissed(eventGeneration: number): boolean {
      if (eventGeneration !== generation || !activeKeys.size) return false;
      activeKeys.clear();
      return true;
    },
    closeItem(eventGeneration: number, key: string): Promise<void> {
      return enqueue(async () => {
        if (eventGeneration !== generation || !activeKeys.has(key) || !backend.closeItem) return;
        try { await backend.closeItem(eventGeneration, key); } catch { /* Best effort. */ }
      });
    },
    dismiss(): Promise<void> {
      generation++;
      activeKeys.clear();
      return enqueue(async () => { try { await backend.dismiss(); } catch { /* Best effort. */ } });
    },
  };
}
