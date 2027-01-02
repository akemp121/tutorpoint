import type { Ref } from "react";
import { AssistantMarkdown } from "./AssistantMarkdown";
import "./TutoringGuidance.css";

export type TutoringStep = { text: string };

type TutoringGuidanceProps = {
  steps: TutoringStep[];
  viewedIndex: number;
  presentedCount: number;
  completed: boolean;
  doneDisabled?: boolean;
  headingRef?: Ref<HTMLDivElement>;
  onViewStep: (index: number) => void;
  onDone: () => void;
};

export function TutoringGuidance({ steps, viewedIndex, presentedCount, completed, doneDisabled = false, headingRef, onViewStep, onDone }: TutoringGuidanceProps) {
  const visibleCount = Math.max(0, Math.min(steps.length, presentedCount));
  const atCompletion = completed && visibleCount > 0 && viewedIndex === steps.length;
  if (!atCompletion && (viewedIndex < 0 || viewedIndex >= visibleCount || !steps[viewedIndex])) return null;

  return <section className="tutoring-guidance" aria-label="Current guidance">
    <div className="tutoring-step-heading">
      <div aria-live="polite" ref={headingRef} tabIndex={-1}>{completed && <p className="tutoring-completed"><span aria-hidden="true">✓</span> Task completed</p>}
      {!atCompletion && <strong>Step {viewedIndex + 1} of {steps.length}</strong>}</div>
      <div className="tutoring-navigation" role="group" aria-label="Step navigation">
        <button type="button" aria-label="Previous step" disabled={viewedIndex === 0} onClick={() => onViewStep(viewedIndex - 1)}>←</button>
        <button type="button" aria-label={completed && viewedIndex === steps.length - 1 ? "Return to completion" : "Next presented step"} disabled={viewedIndex >= (completed ? steps.length : visibleCount - 1)} onClick={() => onViewStep(viewedIndex + 1)}>→</button>
      </div>
    </div>
    {!atCompletion && <><AssistantMarkdown text={steps[viewedIndex].text} />
    <button type="button" className="tutoring-done" disabled={completed || doneDisabled || viewedIndex !== visibleCount - 1} onClick={onDone}>Done</button></>}
  </section>;
}

type SupersededTutoringGuidanceProps = {
  overview: string;
  steps: TutoringStep[];
  stepIds?: readonly string[];
};

export function SupersededTutoringGuidance({ overview, steps, stepIds }: SupersededTutoringGuidanceProps) {
  return <details className="tutoring-history">
    <summary>Superseded guidance</summary>
    <AssistantMarkdown text={overview} />
    {steps.map((step, index) => <section key={index} aria-label={`Superseded step ${index + 1}`} data-archived-step={stepIds?.[index]}>
      <strong>Previous step {index + 1}</strong>
      <AssistantMarkdown text={step.text} />
    </section>)}
  </details>;
}

type HistoricalTutoringPlanProps = {
  overview: string;
  steps: TutoringStep[];
  presentedCount: number;
  completed: boolean;
};

export function HistoricalTutoringPlan({ overview, steps, presentedCount, completed }: HistoricalTutoringPlanProps) {
  const visibleSteps = steps.slice(0, Math.max(0, Math.min(steps.length, presentedCount)));
  return <details className="tutoring-history">
    <summary>Previous plan {completed && <span>✓ Completed</span>}</summary>
    <AssistantMarkdown text={overview} />
    {visibleSteps.map((step, index) => <section key={index} aria-label={`Step ${index + 1}`}>
      <strong>Step {index + 1} of {steps.length}</strong>
      <AssistantMarkdown text={step.text} />
    </section>)}
  </details>;
}
