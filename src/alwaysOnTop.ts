export const alwaysOnTopStorageKey = "tutorpoint.alwaysOnTop";

export interface AlwaysOnTopWindow {
  isAlwaysOnTop(): Promise<boolean>;
  setAlwaysOnTop(value: boolean): Promise<void>;
}

export interface AlwaysOnTopStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

// Only an explicit opt-in is restored; window state is always read back from Tauri.
export async function restoreAlwaysOnTop(window: AlwaysOnTopWindow, storage: AlwaysOnTopStorage): Promise<boolean> {
  const optedIn = storage.getItem(alwaysOnTopStorageKey) === "true";
  if (optedIn) await window.setAlwaysOnTop(true);
  return window.isAlwaysOnTop();
}

export async function changeAlwaysOnTop(window: AlwaysOnTopWindow, storage: AlwaysOnTopStorage, current: boolean): Promise<boolean> {
  await window.setAlwaysOnTop(!current);
  const actual = await window.isAlwaysOnTop();
  if (actual === current) throw new Error("The window state did not change.");
  storage.setItem(alwaysOnTopStorageKey, String(actual));
  return actual;
}
