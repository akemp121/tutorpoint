export type AiOptions = {
  model: "gpt-6-luna" | "gpt-6.1-terra" | "gpt-6.2-sol";
  effort: "low" | "medium" | "high";
  webSearch: boolean;
};

const storageKey = "tutorpoint.openAiOptions";
const defaults: AiOptions = { model: "gpt-6-luna", effort: "high", webSearch: true };

export function loadAiOptions(): AiOptions {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(storageKey) ?? "null");
    if (!value || typeof value !== "object") return { ...defaults };
    const data = value as Record<string, unknown>;
    return {
      model: data.model === "gpt-6-luna" || data.model === "gpt-6.1-terra" || data.model === "gpt-6.2-sol" ? data.model : defaults.model,
      effort: data.effort === "low" || data.effort === "medium" || data.effort === "high" ? data.effort : defaults.effort,
      webSearch: typeof data.webSearch === "boolean" ? data.webSearch : defaults.webSearch,
    };
  } catch {
    return { ...defaults };
  }
}

export function saveAiOptions(options: AiOptions): void {
  localStorage.setItem(storageKey, JSON.stringify({ model: options.model, effort: options.effort, webSearch: options.webSearch }));
}
