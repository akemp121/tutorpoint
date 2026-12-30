/** Coordinates queued snapshots with a normal window close. */
export function createCloseFlush<T>(save: (state: T) => Promise<void>, onError: () => void, clearError: () => void) {
  let queue: Promise<void> = Promise.resolve();
  let dirty = false;
  let closing = false;
  let latest: T | undefined;

  function enqueue(state: T) {
    latest = state;
    dirty = true;
    queue = queue.then(async () => {
      try {
        await save(state);
        if (latest === state) dirty = false;
        clearError();
      } catch {
        onError();
      }
    });
  }

  return {
    update(state: T) { if (!closing) enqueue(state); },
    isClosing: () => closing,
    async close(destroy: () => Promise<void>) {
      if (closing) return;
      closing = true;
      try {
        await queue;
        if (dirty && latest !== undefined) {
          enqueue(latest);
          await queue;
        }
        if (dirty) return;
        await destroy();
      } catch {
        onError();
      } finally {
        closing = false;
      }
    },
  };
}
