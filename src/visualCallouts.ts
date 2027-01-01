import type { CaptureAttachment } from "./capture";
import type { TutoringCallout } from "./tutoringProtocol";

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
}

/** Serialize placement and dismissal so delayed native placement cannot survive newer guidance. */
export function createCalloutController(backend: CalloutBackend) {
  let generation = 0;
  let tail: Promise<unknown> = Promise.resolve();
  function enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = tail.then(operation);
    tail = result.catch(() => {});
    return result;
  }
  return {
    place(callout: TutoringCallout, capture: CaptureAttachment | undefined, stillRelevant: () => boolean): Promise<boolean> {
      const version = ++generation;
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
    dismiss(): Promise<void> {
      generation++;
      return enqueue(async () => { try { await backend.dismiss(); } catch { /* Best effort. */ } });
    },
  };
}
