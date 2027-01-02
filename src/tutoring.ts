export type TutoringDirective =
  | { kind: "plan"; mode: "new" | "append"; overview: string; steps: string[] }
  | { kind: "correct"; mode: "new" | "append" };

export interface TutoringGroup { promptIndex: number; overview: string; steps: string[]; stepIds?: string[] }
export interface TutoringPlan { overview: string; groups: TutoringGroup[]; completed: number; viewed: number; revisions?: TutoringGroup[] }
export interface TutoringState { plans: TutoringPlan[]; activePlan: number | null }

export const emptyTutoring = (): TutoringState => ({ plans: [], activePlan: null });
export const tutoringSteps = (plan: TutoringPlan): string[] => plan.groups.flatMap(group => group.steps);

/** Legacy groups derive IDs from their immutable originating prompt and original position.
 * Sliced groups persist explicit IDs; legacy archives use a separate deterministic namespace
 * because their original position was not stored. IDs are scoped to a project. */
export const tutoringStepId = (group: TutoringGroup, index: number): string => group.stepIds?.[index] ?? `step:${group.promptIndex}:${index}`;
export const archivedTutoringStepId = (group: TutoringGroup, revisionIndex: number, index: number): string => group.stepIds?.[index] ?? `archive:${group.promptIndex}:${revisionIndex}:${index}`;
export interface ResolvedTutoringStep { id: string; planIndex: number; stepIndex: number; number: number; instruction: string; superseded: boolean; group: TutoringGroup }
export function resolveTutoringStep(state: TutoringState, id: string): ResolvedTutoringStep | undefined {
  for (const [planIndex, plan] of state.plans.entries()) {
    let offset = 0;
    for (const group of plan.groups) {
      for (let index = 0; index < group.steps.length; index++) {
        if (tutoringStepId(group, index) === id) return { id, planIndex, stepIndex: offset + index, number: offset + index + 1, instruction: group.steps[index], superseded: false, group };
      }
      offset += group.steps.length;
    }
    for (const [revisionIndex, group] of (plan.revisions ?? []).entries()) {
      for (let index = 0; index < group.steps.length; index++) {
        const archivedId = archivedTutoringStepId(group, revisionIndex, index);
        if (archivedId === id) {
          const preceding = plan.groups.filter(item => item.promptIndex <= group.promptIndex).reduce((sum, item) => sum + item.steps.length, 0);
          return { id, planIndex, stepIndex: preceding, number: preceding + 1, instruction: group.steps[index], superseded: true, group };
        }
      }
    }
  }
}
export function viewedTutoringStep(state: TutoringState): ResolvedTutoringStep | undefined {
  const plan = state.activePlan === null ? undefined : state.plans[state.activePlan];
  if (!plan) return undefined;
  let index = plan.viewed;
  for (const group of plan.groups) {
    if (index < group.steps.length) return resolveTutoringStep(state, tutoringStepId(group, index));
    index -= group.steps.length;
  }
}

function validStepIds(group: TutoringGroup): boolean {
  return group.stepIds === undefined || (Array.isArray(group.stepIds) && group.stepIds.length === group.steps.length && group.stepIds.every(id => typeof id === "string" && !!id));
}

/** Validate untrusted persisted state, including its links to conversation prompts. */
export function validTutoring(value: unknown, promptCount = Number.MAX_SAFE_INTEGER): value is TutoringState {
  if (!value || typeof value !== "object") return false;
  const state = value as TutoringState;
  if (!Array.isArray(state.plans) || (state.plans.length === 0 ? state.activePlan !== null : state.activePlan !== state.plans.length - 1)) return false;
  const indices = new Set<number>();
  const stepIds = new Set<string>();
  let previousPlanStart = -1;
  for (const [index, plan] of state.plans.entries()) {
    if (!plan || typeof plan.overview !== "string" || !plan.overview.trim() || !Array.isArray(plan.groups) || !plan.groups.length) return false;
    let last = -1;
    let count = 0;
    for (const group of plan.groups) {
      if (!group || !Number.isSafeInteger(group.promptIndex) || group.promptIndex < 0 || group.promptIndex >= promptCount || group.promptIndex <= last || indices.has(group.promptIndex) ||
          typeof group.overview !== "string" || !group.overview.trim() || !Array.isArray(group.steps) || !group.steps.length ||
          !group.steps.every(step => typeof step === "string" && !!step.trim()) || !validStepIds(group)) return false;
      for (let i = 0; i < group.steps.length; i++) {
        const id = tutoringStepId(group, i);
        if (stepIds.has(id)) return false;
        stepIds.add(id);
      }
      last = group.promptIndex;
      indices.add(last);
      count += group.steps.length;
    }
    if (plan.revisions !== undefined && (!Array.isArray(plan.revisions) || !plan.revisions.every(group =>
      group && Number.isSafeInteger(group.promptIndex) && group.promptIndex >= 0 && group.promptIndex < promptCount &&
      group.promptIndex < last && typeof group.overview === "string" && !!group.overview.trim() &&
      Array.isArray(group.steps) && group.steps.length > 0 && group.steps.every(step => typeof step === "string" && !!step.trim()) && validStepIds(group)
    ))) return false;
    for (const [revisionIndex, group] of (plan.revisions ?? []).entries()) {
      for (let i = 0; i < group.steps.length; i++) {
        const id = archivedTutoringStepId(group, revisionIndex, i);
        if (stepIds.has(id)) return false;
        stepIds.add(id);
      }
    }
    if (plan.overview !== plan.groups[0].overview || plan.groups[0].promptIndex <= previousPlanStart ||
        !Number.isSafeInteger(plan.completed) || plan.completed < 0 || plan.completed > count ||
        !Number.isSafeInteger(plan.viewed) || plan.viewed < 0 || plan.viewed > plan.completed ||
        (index < state.plans.length - 1 && plan.completed !== count)) return false;
    previousPlanStart = plan.groups[0].promptIndex;
  }
  // Groups in an older plan cannot postdate the creation of its successor.
  return state.plans.every((plan, i) => i === state.plans.length - 1 || plan.groups[plan.groups.length - 1].promptIndex < state.plans[i + 1].groups[0].promptIndex);
}

function checked(state: TutoringState): TutoringState {
  if (!validTutoring(state)) throw new Error("Invalid tutoring state");
  return JSON.parse(JSON.stringify(state)) as TutoringState;
}

export function applyTutoring(state: TutoringState, directive: TutoringDirective, promptIndex: number): TutoringState {
  const next = checked(state);
  if (!Number.isSafeInteger(promptIndex) || promptIndex < 0 || !directive || (directive.mode !== "new" && directive.mode !== "append")) throw new Error("Invalid tutoring directive");
  const active = next.activePlan === null ? undefined : next.plans[next.activePlan];
  const latest = active?.groups[active.groups.length - 1];
  if (latest && promptIndex <= latest.promptIndex) throw new Error("Prompt index must advance");
  if (directive.kind === "plan") {
    if (typeof directive.overview !== "string" || !directive.overview.trim() || !Array.isArray(directive.steps) || !directive.steps.length || !directive.steps.every(step => typeof step === "string" && !!step.trim())) throw new Error("Invalid tutoring plan");
    const group = { promptIndex, overview: directive.overview, steps: [...directive.steps] };
    if (directive.mode === "new") {
      if (active && active.completed !== tutoringSteps(active).length) throw new Error("Cannot replace an active plan");
      next.plans.push({ overview: group.overview, groups: [group], completed: 0, viewed: 0 });
      next.activePlan = next.plans.length - 1;
    } else {
      if (!active) throw new Error("No plan to append to");
      const oldCount = tutoringSteps(active).length;
      if (active.completed !== oldCount) throw new Error("Cannot append to an active plan");
      active.groups.push(group);
      active.viewed = oldCount;
    }
  } else if (directive.kind === "correct") {
    if (active?.revisions !== undefined || next.plans[next.plans.length - 2]?.revisions !== undefined) throw new Error("Cannot reclassify revised guidance");
    if (!active || !latest) throw new Error("No plan group to correct");
    if (directive.mode === "new") {
      if (active.groups.length < 2) throw new Error("Group is already a new plan");
      const prefix = tutoringSteps(active).length - latest.steps.length;
      if (active.completed < prefix) throw new Error("Cannot pivot an active plan");
      active.groups.pop();
      const completed = active.completed - prefix;
      const viewed = Math.max(0, active.viewed - prefix);
      active.completed = prefix;
      active.viewed = Math.min(active.viewed, prefix);
      next.plans.push({ overview: latest.overview, groups: [latest], completed, viewed });
      next.activePlan = next.plans.length - 1;
    } else {
      if (active.groups.length !== 1 || next.plans.length < 2) throw new Error("Group is not a new plan");
      const previous = next.plans[next.plans.length - 2];
      const prefix = tutoringSteps(previous).length;
      previous.groups.push(latest);
      previous.completed = prefix + active.completed;
      previous.viewed = prefix + active.viewed;
      next.plans.pop();
      next.activePlan = next.plans.length - 1;
    }
  } else throw new Error("Invalid tutoring directive");
  if (!validTutoring(next)) throw new Error("Unsafe tutoring change");
  return next;
}

/** Replace unfinished guidance; the caller must say whether the current step was actually shown. */
export function reviseTutoring(state: TutoringState, revision: { overview: string; steps: string[] }, promptIndex: number, currentStepPresented: boolean): TutoringState {
  const next = checked(state);
  const plan = next.activePlan === null ? undefined : next.plans[next.activePlan];
  if (!plan || plan.completed === tutoringSteps(plan).length) throw new Error("No unfinished plan to revise");
  if (!Number.isSafeInteger(promptIndex) || promptIndex <= plan.groups[plan.groups.length - 1].promptIndex ||
      typeof currentStepPresented !== "boolean" || !revision || typeof revision.overview !== "string" || !revision.overview.trim() ||
      !Array.isArray(revision.steps) || !revision.steps.length || !revision.steps.every(step => typeof step === "string" && !!step.trim())) throw new Error("Invalid tutoring revision");
  let remaining = plan.completed;
  const completedGroups: TutoringGroup[] = [];
  let current: TutoringGroup | undefined;
  for (const group of plan.groups) {
    const count = Math.min(remaining, group.steps.length);
    if (count) completedGroups.push({ ...group, steps: group.steps.slice(0, count), stepIds: group.steps.slice(0, count).map((_, index) => tutoringStepId(group, index)) });
    if (!current && count < group.steps.length) current = { ...group, steps: [group.steps[count]], stepIds: [tutoringStepId(group, count)] };
    remaining -= count;
  }
  plan.revisions ??= [];
  if (currentStepPresented && current) plan.revisions.push(current);
  plan.groups = [...completedGroups, { promptIndex, overview: revision.overview, steps: [...revision.steps] }];
  plan.overview = plan.groups[0].overview;
  if (!validTutoring(next)) throw new Error("Unsafe tutoring revision");
  return next;
}

export function navigateTutoring(state: TutoringState, delta: -1 | 1): TutoringState {
  const next = checked(state);
  if (delta !== -1 && delta !== 1) throw new Error("Invalid navigation");
  const plan = next.activePlan === null ? undefined : next.plans[next.activePlan];
  if (plan) plan.viewed = Math.max(0, Math.min(plan.viewed + delta, plan.completed));
  return next;
}

export function completeTutoringStep(state: TutoringState): TutoringState {
  const next = checked(state);
  const plan = next.activePlan === null ? undefined : next.plans[next.activePlan];
  if (!plan || plan.completed === tutoringSteps(plan).length || plan.viewed !== plan.completed) throw new Error("No current step to complete");
  plan.completed++;
  plan.viewed = plan.completed;
  return next;
}

export function tutoringContext(state?: TutoringState): string {
  const plan = state?.activePlan == null ? undefined : state.plans[state.activePlan];
  if (!plan) return 'No existing tutoring plan.';
  const steps = tutoringSteps(plan);
  const group = plan.groups[plan.groups.length - 1];
  return JSON.stringify({
    status: plan.completed === steps.length ? 'completed' : 'active',
    planCount: state?.plans.length,
    latestGroupIsAppend: plan.groups.length > 1,
    finishedSteps: plan.completed,
    totalSteps: steps.length,
    viewedStep: plan.viewed < steps.length ? plan.viewed + 1 : null,
    overview: plan.overview.slice(0, 2000),
    latestGroupOverview: group.overview.slice(0, 2000),
    viewedInstruction: steps[plan.viewed]?.slice(0, 3000),
    currentInstruction: steps[plan.completed]?.slice(0, 3000),
    lastCompletedInstruction: plan.completed ? steps[plan.completed - 1]?.slice(0, 3000) : undefined,
  });
}
