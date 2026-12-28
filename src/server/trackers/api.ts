// The tracker adapter contract (design D1): a small issue model every tracker has, spoken by one adapter per provider.

import { type IssueState, type StateRole, sameState, type TrackerState } from '../../shared/trackers';

export interface TrackerIssue {
  /** Stable and unique per provider: "owner/repo#12" on GitHub, "MEM-482" on Linear. */
  key: string;
  url: string;
  /** Changes on every edit of the issue, an ISO time (two-way's later-wins reads it): GitHub's updated_at. */
  version: string;
  title: string;
  body: string;
  /** The state's own name: "open"/"closed" on GitHub, a workflow state on Linear. */
  state: IssueState;
  stateRole: StateRole;
  labels: string[];
  /** Logins on GitHub, e-mail addresses on Linear: what the mapping's people rows name. */
  assignees: string[];
}

export interface IssueQuery {
  /** By role: an open or a closed state. */
  state?: StateRole | 'all';
  /** Every one of them must be on the issue. */
  labels?: string[];
  limit?: number;
}

export interface IssueDraft {
  title: string;
  body: string;
  /**
   * A state the provider lists for the target, or for a status with no mapping row its role word ("open", "closed"):
   * then any state of that role will do, and an issue that already has one keeps it.
   */
  state: IssueState;
  /** The labels the mapping wants on the issue. */
  labels: string[];
  /** Every label the mapping knows; an issue's other labels are kept. */
  managedLabels: string[];
  /** Absent leaves the issue's assignees alone. */
  assignees?: string[];
}

/** Where an adapter works: the connection's target and its secret. Built on the server, never sent anywhere else. */
export interface AdapterTarget {
  target: string;
  secret: string;
}

export interface TrackerAdapter {
  readonly provider: string;
  readonly label: string;
  /** Why a target is malformed for this provider, or null when it is fine. */
  checkTarget(target: string): string | null;
  /** Whether an issue key belongs to the target (an export only updates its own issues). */
  owns(target: string, key: string): boolean;
  /** The states an issue of the target can be in, each with its role; a mapping row names one of them. */
  states(at: AdapterTarget): Promise<TrackerState[]>;
  list(at: AdapterTarget, query: IssueQuery): Promise<TrackerIssue[]>;
  create(at: AdapterTarget, draft: IssueDraft): Promise<TrackerIssue>;
  update(at: AdapterTarget, key: string, draft: IssueDraft): Promise<TrackerIssue>;
}

export type TrackerErrorKind = 'auth' | 'not_found' | 'rate_limited' | 'invalid' | 'unavailable';

/** A tracker call that failed. Its message is ours and short: never the secret, never a response body. */
export class TrackerError extends Error {
  constructor(
    readonly kind: TrackerErrorKind,
    message: string,
  ) {
    super(message);
    this.name = 'TrackerError';
  }
}

export const MAX_IMPORT = 200;

/** The labels an issue should have after an export: its unmanaged labels, then the wanted ones. */
export function mergeLabels(current: readonly string[], draft: Pick<IssueDraft, 'labels' | 'managedLabels'>): string[] {
  const managed = new Set(draft.managedLabels.map((l) => l.toLowerCase()));
  const kept = current.filter((l) => !managed.has(l.toLowerCase()));
  const out = [...kept];
  for (const l of draft.labels) if (!out.some((o) => o.toLowerCase() === l.toLowerCase())) out.push(l);
  return out;
}

/** Whether an issue matches a query's state and labels (labels without regard to case). */
export function matchesQuery(issue: TrackerIssue, query: IssueQuery): boolean {
  const state = query.state ?? 'open';
  if (state !== 'all' && issue.stateRole !== state) return false;
  const have = new Set(issue.labels.map((l) => l.toLowerCase()));
  return (query.labels ?? []).every((l) => have.has(l.toLowerCase()));
}

/** Whether an issue's state is the draft's: the same name, or the draft's role word and a state of that role. */
export function stateMatches(issue: Pick<TrackerIssue, 'state' | 'stateRole'>, draftState: string): boolean {
  if (sameState(issue.state, draftState)) return true;
  return (draftState === 'open' || draftState === 'closed') && issue.stateRole === draftState;
}

/** GitHub's two states, the fixed list of a provider whose states are told apart by labels. */
export const OPEN_CLOSED: readonly TrackerState[] = [
  { name: 'open', role: 'open' },
  { name: 'closed', role: 'closed' },
];

/** Providers by id; the server builds one at startup, tests bring their own. */
export type TrackerRegistry = ReadonlyMap<string, TrackerAdapter>;
