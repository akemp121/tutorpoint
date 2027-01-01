import { AssistantMarkdown } from "./AssistantMarkdown";
import "./TutoringGuidance.css";

export type TutoringStep = { text: string };

type TutoringGuidanceProps = {
  steps: TutoringStep[];
  viewedIndex: number;
  presentedCount: number;
  completed: boolean;
  doneDisabled?: boolean;
  onViewStep: (index: number) => void;
  onDone: () => void;
};

export function TutoringGuidance({ steps, viewedIndex, presentedCount, completed, doneDisabled = false, onViewStep, onDone }: TutoringGuidanceProps) {
  const visibleCount = Math.max(0, Math.min(steps.length, presentedCount));
  if (viewedIndex < 0 || viewedIndex >= visibleCount || !steps[viewedIndex]) return null;

  return <section className="tutoring-guidance" aria-label="Current guidance">
    {completed && <p className="tutoring-completed"><span aria-hidden="true">✓</span> Task completed</p>}
    <div className="tutoring-step-heading">
      <strong>Step {viewedIndex + 1} of {steps.length}</strong>
      <div className="tutoring-navigation" aria-label="Step navigation">
        <button type="button" aria-label="Previous step" disabled={viewedIndex === 0} onClick={() => onViewStep(viewedIndex - 1)}>←</button>
        <button type="button" aria-label="Next presented step" disabled={viewedIndex >= visibleCount - 1} onClick={() => onViewStep(viewedIndex + 1)}>→</button>
      </div>
    </div>
    <AssistantMarkdown text={steps[viewedIndex].text} />
    <button type="button" className="tutoring-done" disabled={completed || doneDisabled || viewedIndex !== visibleCount - 1} onClick={onDone}>Done</button>
  </section>;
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
