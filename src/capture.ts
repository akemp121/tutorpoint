export interface CaptureRegion { x: number; y: number; width: number; height: number }
export interface CaptureAttachment { id: string; width: number; height: number; region: CaptureRegion | null; capturedAt: number }
export interface CaptureMonitor { id: string; name: string }
export interface CaptureSettings { disabledMonitorIds: string[]; automaticCapture: boolean; visualCallouts: boolean }

const settingsKey = "tutorpoint.capture.settings.v1";
export const defaultCaptureSettings = (): CaptureSettings => ({ disabledMonitorIds: [], automaticCapture: true, visualCallouts: true });
export function loadCaptureSettings(): CaptureSettings {
  try {
    const value = JSON.parse(localStorage.getItem(settingsKey) ?? "null");
    if (!value || !Array.isArray(value.disabledMonitorIds) || !value.disabledMonitorIds.every((id: unknown) => typeof id === "string") || typeof value.automaticCapture !== "boolean" || typeof value.visualCallouts !== "boolean") return defaultCaptureSettings();
    return value;
  } catch { return defaultCaptureSettings(); }
}
export function saveCaptureSettings(settings: CaptureSettings): void {
  localStorage.setItem(settingsKey, JSON.stringify(settings));
}
