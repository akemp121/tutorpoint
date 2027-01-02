import { useEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { changeAlwaysOnTop, restoreAlwaysOnTop } from "./alwaysOnTop";
import "./WindowControls.css";

export function AlwaysOnTopToggle() {
  const [actual, setActual] = useState<boolean | null>(null);
  const [pending, setPending] = useState(true);
  const [error, setError] = useState("");
  const busy = useRef(true);

  useEffect(() => {
    let mounted = true;
    const appWindow = getCurrentWindow();
    async function refresh() {
      try { const value = await appWindow.isAlwaysOnTop(); if (mounted) setActual(value); }
      catch { if (mounted) { setActual(null); setError("Could not read the always-on-top window state."); } }
    }
    async function initialize() {
      try { const value = await restoreAlwaysOnTop(appWindow, localStorage); if (mounted) setActual(value); }
      catch { if (mounted) setError("Could not restore the always-on-top preference."); await refresh(); }
      finally { busy.current = false; if (mounted) setPending(false); }
    }
    function onFocus() {
      if (busy.current) return;
      busy.current = true;
      setPending(true);
      void refresh().finally(() => { busy.current = false; if (mounted) setPending(false); });
    }
    void initialize();
    window.addEventListener("focus", onFocus);
    return () => { mounted = false; window.removeEventListener("focus", onFocus); };
  }, []);

  async function toggle() {
    if (actual === null || busy.current) return;
    busy.current = true;
    setPending(true);
    setError("");
    const appWindow = getCurrentWindow();
    try { setActual(await changeAlwaysOnTop(appWindow, localStorage, actual)); }
    catch {
      setError("Could not change or save the always-on-top preference. Check the window state and try again.");
      try { setActual(await appWindow.isAlwaysOnTop()); } catch { setActual(null); }
    } finally { busy.current = false; setPending(false); }
  }

  return <span className="always-on-top-control">
    <button type="button" className="always-on-top-toggle" aria-label="Always on top" aria-pressed={actual ?? false} disabled={pending || actual === null} title={actual ? "Turn off always on top" : "Keep window always on top"} onClick={() => void toggle()}>
      <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M8 10V7a4 4 0 0 1 8 0v3M6 10h12v10H6zM12 14v2" /></svg>
    </button>
    {error && <span className="always-on-top-error" role="alert">{error}</span>}
  </span>;
}

export function ScreenCheckButton({ disabled, onClick }: { disabled: boolean; onClick: () => void }) {
  return <button type="button" className="screen-check-button" aria-label="Check screen" title="Check screen" disabled={disabled} onClick={onClick}>
    <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M4 7h4l1.5-2h5L16 7h4v12H4z" /><circle cx="12" cy="13" r="3" /></svg>
  </button>;
}
