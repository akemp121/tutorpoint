import "./FreshProjectSuggestion.css";

export type FreshProjectDecision = "stay" | "transfer" | "keep-blank";

export function FreshProjectSuggestion({ reason, hasBlankDraft, onDecision }: {
  reason: string;
  hasBlankDraft: boolean;
  onDecision: (decision: FreshProjectDecision) => void;
}) {
  return <section className="fresh-project-suggestion" aria-label="New project suggestion">
    <strong>Start a new project?</strong>
    <p>{reason}</p>
    <p>{hasBlankDraft
      ? "Your New Project draft already contains unsent work. Choose which draft to keep."
      : "You can copy this request and its attachments into an editable new-project draft."}</p>
    <div className="fresh-project-suggestion__actions" role="group" aria-label="New project decision">
      <button type="button" onClick={() => onDecision("stay")}>Stay in current project</button>
      <button type="button" onClick={() => onDecision("transfer")}>{hasBlankDraft ? "Replace New Project draft with this request" : "Copy request to new project"}</button>
      {hasBlankDraft && <button type="button" onClick={() => onDecision("keep-blank")}>Keep existing New Project draft</button>}
    </div>
  </section>;
}
