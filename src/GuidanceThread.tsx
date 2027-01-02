import type { ReactNode } from "react";
import "./GuidanceThread.css";

type GuidanceThreadProps = {
  stepNumber: number;
  children: ReactNode;
  defaultOpen?: boolean;
};

export function GuidanceThread({ stepNumber, children, defaultOpen = false }: GuidanceThreadProps) {
  return <details className="guidance-thread" open={defaultOpen || undefined}>
    <summary>Follow-ups for step {stepNumber}</summary>
    {children}
  </details>;
}

type ReturnToStepProps = {
  stepNumber: number;
  onReturn: () => void;
};

export function ReturnToStep({ stepNumber, onReturn }: ReturnToStepProps) {
  return <button type="button" className="guidance-return" onClick={onReturn}>
    <span aria-hidden="true">↑</span> Return to step {stepNumber}
  </button>;
}
