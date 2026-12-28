// An in-memory issue tracker for tests: every service, REST, MCP and e2e test uses it, never a real tracker.
// `e2e/fake-github.ts` serves one over HTTP with GitHub's routes, so the e2e spec runs the real GitHub adapter on it.

import { ownsIssueKey, type StateRole, sameState, type TrackerState } from '../../shared/trackers';
import {
  type AdapterTarget,
  type IssueDraft,
  type IssueQuery,
  MAX_IMPORT,
  matchesQuery,
  mergeLabels,
  OPEN_CLOSED,
  type TrackerAdapter,
  TrackerError,
  type TrackerIssue,
} from './api';

export interface FakeTrackerOptions {
  provider?: string;
  /** The only secret it accepts; any secret when absent. */
  secret?: string;
  /** The URL issues link to. */
  baseUrl?: string;
  /** The states it lists; GitHub's "open" and "closed" when absent. */
  states?: readonly TrackerState[];
  /** "repo" (the default): targets "owner/repo", keys "owner/repo#n". "team": targets "TEAM", keys "TEAM-n" (Linear). */
  keys?: 'repo' | 'team';
}

/**
 * Targets are "owner/repo" and keys "owner/repo#n", or with `keys: 'team'` "TEAM" and "TEAM-n" as on Linear; versions
 * an ISO time that moves one second per change.
 */
export class FakeTracker implements TrackerAdapter {
  readonly provider: string;
  readonly label = 'Fake tracker';
  private readonly issues = new Map<string, TrackerIssue[]>();
  private readonly numbers = new Map<string, number>();
  private clock = Date.parse('2026-11-14T08:00:00Z');
  /** Every call, in order, without the secret: what tests assert on. */
  readonly calls: { op: 'list' | 'create' | 'update'; target: string; key?: string }[] = [];
  /** Fails the next n calls of this kind with this error, for tests of partial failure. */
  private failures: { op: 'list' | 'create' | 'update'; error: TrackerError; after: number }[] = [];

  constructor(private readonly opts: FakeTrackerOptions = {}) {
    this.provider = opts.provider ?? 'fake';
  }

  checkTarget(target: string): string | null {
    if (this.opts.keys === 'team') return /^[A-Za-z0-9]{1,10}$/.test(target) ? null : 'target must be "TEAM"';
    return /^[\w.-]+\/[\w.-]+$/.test(target) ? null : 'target must be "owner/repo"';
  }

  owns(target: string, key: string): boolean {
    return ownsIssueKey(this.opts.keys === 'team' ? 'linear' : 'fake', target, key);
  }

  async states(): Promise<TrackerState[]> {
    return structuredClone([...(this.opts.states ?? OPEN_CLOSED)]);
  }

  /** The role of a state it lists ("open" for one it doesn't). */
  roleOf(state: string): StateRole {
    return (this.opts.states ?? OPEN_CLOSED).find((s) => sameState(s.name, state))?.role ?? 'open';
  }

  /** A listed state's own name; a role word picks the first state of that role (an unmapped status's export). */
  private stateNamed(state: string): string {
    const list = this.opts.states ?? OPEN_CLOSED;
    const hit = list.find((s) => sameState(s.name, state));
    if (hit) return hit.name;
    const byRole = list.find((s) => s.role === state);
    return byRole ? byRole.name : state;
  }

  /** Puts an issue on the tracker as someone there would; returns it. */
  seed(target: string, issue: Partial<TrackerIssue> & { title: string }): TrackerIssue {
    const list = this.listOf(target);
    const n = (this.numbers.get(target) ?? 0) + 1;
    this.numbers.set(target, n);
    const team = this.opts.keys === 'team';
    const key = team ? `${target.toUpperCase()}-${n}` : `${target}#${n}`;
    const state = this.stateNamed(issue.state ?? 'open');
    const made: TrackerIssue = {
      key,
      url: `${this.opts.baseUrl ?? 'https://tracker.example'}/${team ? `issue/${key}` : `${target}/issues/${n}`}`,
      version: this.tick(),
      body: '',
      labels: [],
      assignees: [],
      ...issue,
      state,
      stateRole: this.roleOf(state),
    };
    list.push(made);
    return structuredClone(made);
  }

  /** Changes an issue as someone on the tracker would; its version moves. */
  edit(key: string, patch: Partial<Omit<TrackerIssue, 'key' | 'url' | 'version'>>): TrackerIssue {
    const issue = this.find(key);
    Object.assign(issue, structuredClone(patch), { version: this.tick() });
    if (patch.state !== undefined) Object.assign(issue, { state: this.stateNamed(patch.state) });
    issue.stateRole = this.roleOf(issue.state);
    return structuredClone(issue);
  }

  /** Removes an issue, as a deletion on the tracker would. */
  remove(key: string) {
    for (const list of this.issues.values()) {
      const i = list.findIndex((x) => x.key === key);
      if (i >= 0) list.splice(i, 1);
    }
  }

  all(target: string): TrackerIssue[] {
    return structuredClone(this.listOf(target));
  }

  get(key: string): TrackerIssue | null {
    try {
      return structuredClone(this.find(key));
    } catch {
      return null;
    }
  }

  /** The next call of `op`, after `after` successful ones, fails with `error`. */
  failNext(op: 'list' | 'create' | 'update', error: TrackerError, after = 0) {
    this.failures.push({ op, error, after });
  }

  async list(at: AdapterTarget, query: IssueQuery): Promise<TrackerIssue[]> {
    this.enter('list', at);
    const limit = Math.min(query.limit ?? MAX_IMPORT, MAX_IMPORT);
    return structuredClone(this.listOf(at.target).filter((i) => matchesQuery(i, query))).slice(0, limit);
  }

  async create(at: AdapterTarget, draft: IssueDraft): Promise<TrackerIssue> {
    this.enter('create', at);
    return this.seed(at.target, {
      title: draft.title,
      body: draft.body,
      state: draft.state,
      labels: mergeLabels([], draft),
      assignees: draft.assignees ?? [],
    });
  }

  async update(at: AdapterTarget, key: string, draft: IssueDraft): Promise<TrackerIssue> {
    this.enter('update', at, key);
    if (!this.owns(at.target, key)) throw new TrackerError('not_found', `issue ${key} not found`);
    const issue = this.find(key);
    // A role word keeps a state of that role (an unmapped status), as the real adapters do.
    const keep = (draft.state === 'open' || draft.state === 'closed') && issue.stateRole === draft.state;
    const state = keep ? issue.state : this.stateNamed(draft.state);
    Object.assign(issue, {
      title: draft.title,
      body: draft.body,
      state,
      stateRole: this.roleOf(state),
      labels: mergeLabels(issue.labels, draft),
      ...(draft.assignees ? { assignees: [...draft.assignees] } : {}),
      version: this.tick(),
    });
    return structuredClone(issue);
  }

  private enter(op: 'list' | 'create' | 'update', at: AdapterTarget, key?: string) {
    this.calls.push({ op, target: at.target, ...(key ? { key } : {}) });
    const i = this.failures.findIndex((f) => f.op === op);
    if (i >= 0) {
      const f = this.failures[i]!;
      if (f.after === 0) {
        this.failures.splice(i, 1);
        throw f.error;
      }
      f.after--;
    }
    if (this.opts.secret !== undefined && at.secret !== this.opts.secret) {
      throw new TrackerError('auth', 'the tracker refused the credential');
    }
  }

  private listOf(target: string): TrackerIssue[] {
    const list = this.issues.get(target) ?? [];
    this.issues.set(target, list);
    return list;
  }

  private find(key: string): TrackerIssue {
    for (const list of this.issues.values()) {
      const hit = list.find((x) => x.key === key);
      if (hit) return hit;
    }
    throw new TrackerError('not_found', `issue ${key} not found`);
  }

  /** Sets the tracker's clock: the next change gets a version one second after it (for conflicts, which compare times). */
  setTime(iso: string) {
    this.clock = Date.parse(iso);
  }

  private tick(): string {
    this.clock += 1000;
    return new Date(this.clock).toISOString();
  }
}
