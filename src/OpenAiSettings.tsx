import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { AiOptions } from "./openAiPreferences";
import { DismissibleError } from "./DismissibleError";

export function OpenAiSettings({ options, onChange, onKeySaved }: { options: AiOptions; onChange: (s: AiOptions) => void; onKeySaved?: () => void }) {
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    invoke<boolean>("ai_key_status").then(status => {
      if (active) setConfigured(status);
    }).catch(() => {
      if (active) setError("Unable to check the OpenAI key status.");
    }).finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, []);

  async function saveKey(event: React.FormEvent) {
    event.preventDefault();
    if (!key.trim() || busy) return;
    setBusy(true);
    setError("");
    try {
      await invoke("ai_set_key", { key });
      setConfigured(true);
      setKey("");
      onKeySaved?.();
    } catch {
      setError("Unable to save the OpenAI key. Check the key and try again.");
    } finally { setBusy(false); }
  }

  async function removeKey() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await invoke("ai_remove_key");
      setConfigured(false);
      setKey("");
    } catch {
      setError("Unable to remove the OpenAI key. Try again.");
    } finally { setBusy(false); }
  }

  return <section aria-label="OpenAI settings">
    <h2>OpenAI</h2>
    <p aria-live="polite">{configured === null ? (busy ? "Checking key status…" : "Key status unavailable.") : configured ? "API key configured." : "No API key configured."}</p>
    <form onSubmit={saveKey}>
      <label>OpenAI API key <input type="password" autoComplete="off" value={key} onChange={event => setKey(event.target.value)} /></label>
      <button type="submit" disabled={busy || !key.trim()}>{configured ? "Replace key" : "Save key"}</button>
      {configured && <button type="button" disabled={busy} onClick={removeKey}>Remove key</button>}
    </form>
    <p>Removing the local key does not revoke it with OpenAI.</p>
    {error && <DismissibleError message={error} onDismiss={() => setError("")} />}
    <label>Model <select value={options.model} onChange={event => onChange({ ...options, model: event.target.value as AiOptions["model"] })}>
      <option value="gpt-6-luna">GPT-6 Luna</option><option value="gpt-6.1-terra">GPT-6.1 Terra</option><option value="gpt-6.2-sol">GPT-6.2 Sol</option>
    </select></label>
    <label>Thinking level <select value={options.effort} onChange={event => onChange({ ...options, effort: event.target.value as AiOptions["effort"] })}>
      <option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option>
    </select></label>
    <label><input type="checkbox" checked={options.webSearch} onChange={event => onChange({ ...options, webSearch: event.target.checked })} /> Web search</label>
    <p>Changes apply to new requests. Model access and supported thinking levels depend on your OpenAI account.</p>
  </section>;
}
