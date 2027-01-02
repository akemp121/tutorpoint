import { resolveTutoringStep, tutoringStepId } from "./tutoring";
import type { ResolvedTutoringStep, TutoringState } from "./tutoring";

export interface IndexedGuidanceTurn<T> { index: number; prompt: T }
export interface GuidanceThread<T> { step: ResolvedTutoringStep; turns: IndexedGuidanceTurn<T>[] }

/** Resolve the effective view, which can temporarily differ from the persisted plan view. */
export function selectedGuidanceStep(state: TutoringState, viewedIndex: number): ResolvedTutoringStep | undefined {
  const plan = state.activePlan === null ? undefined : state.plans[state.activePlan];
  if (!plan || !Number.isSafeInteger(viewedIndex) || viewedIndex < 0) return undefined;
  let index = viewedIndex;
  for (const group of plan.groups) {
    if (index < group.steps.length) return resolveTutoringStep(state, tutoringStepId(group, index));
    index -= group.steps.length;
  }
}

/** Partition turns without losing legacy or unresolved associations from the main view. */
export function guidanceThreads<T extends { stepId?: string }>(state: TutoringState, viewedIndex: number, prompts: readonly T[]): {
  selectedStep: ResolvedTutoringStep | undefined;
  selectedTurns: IndexedGuidanceTurn<T>[];
  mainTurns: IndexedGuidanceTurn<T>[];
  otherThreads: GuidanceThread<T>[];
} {
  const selectedStep = selectedGuidanceStep(state, viewedIndex);
  const selectedTurns: IndexedGuidanceTurn<T>[] = [];
  const mainTurns: IndexedGuidanceTurn<T>[] = [];
  const otherThreads: GuidanceThread<T>[] = [];
  const threads = new Map<string, GuidanceThread<T>>();
  prompts.forEach((prompt, index) => {
    const turn = { index, prompt };
    const step = prompt.stepId ? resolveTutoringStep(state, prompt.stepId) : undefined;
    if (!step || step.id === selectedStep?.id) {
      mainTurns.push(turn);
      if (step) selectedTurns.push(turn);
      return;
    }
    let thread = threads.get(step.id);
    if (!thread) {
      thread = { step, turns: [] };
      threads.set(step.id, thread);
      otherThreads.push(thread);
    }
    thread.turns.push(turn);
  });
  return { selectedStep, selectedTurns, mainTurns, otherThreads };
}
