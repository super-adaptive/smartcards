// Linear issues over its GraphQL API with a personal API key (design: docs/superpowers/specs/2026-11-16-linear-tracker-
// design.md). The API URL is server configuration (`SMARTCARDS_LINEAR_API_URL`), never a connection's, so a board
// admin can't point the server's requests elsewhere. A target is a team key ("MEM"), optionally with a project
// ("MEM/Roadmap"); keys are Linear's identifiers ("MEM-482"); states are the team's workflow states.

import { ownsIssueKey, type StateRole, sameState, type TrackerState } from '../../shared/trackers';
import {
  type AdapterTarget,
  type IssueDraft,
  type IssueQuery,
  MAX_IMPORT,
  matchesQuery,
  mergeLabels,
  type TrackerAdapter,
  TrackerError,
  type TrackerIssue,
} from './api';

export const LINEAR_API = 'https://api.linear.app/graphql';
const TARGET = /^([A-Za-z0-9]{1,10})(?:\/([^/]{1,100}))?$/;
const PAGE = 50;

/**
 * Linear's workflow state types, in the order its settings list them; completed, canceled and duplicate are closed, the
 * rest open. A team has a Duplicate state of type `duplicate` (verified on 2026-11-16), which Linear's own UI files under
 * Canceled.
 */
const OPEN_TYPES = ['triage', 'backlog', 'unstarted', 'started'];
const CLOSED_TYPES = ['completed', 'canceled', 'duplicate'];
const TYPE_ORDER = [...OPEN_TYPES, ...CLOSED_TYPES];
const typeRank = (type: string) => {
  const i = TYPE_ORDER.indexOf(type);
  return i < 0 ? TYPE_ORDER.length : i;
};
const roleOfType = (type: string): StateRole => (CLOSED_TYPES.includes(type) ? 'closed' : 'open');

export interface LinearOptions {
  apiUrl?: string;
  fetch?: typeof globalThis.fetch;
}

interface LinState {
  id: string;
  name: string;
  type: string;
  position: number;
}
interface LinLabel {
  id: string;
  name: string;
}
interface LinIssue {
  id: string;
  identifier: string;
  url: string;
  updatedAt: string;
  title: string;
  description: string | null;
  state: { id: string; name: string; type: string } | null;
  labels: { nodes: LinLabel[] } | null;
  assignee: { email: string | null } | null;
  team?: { key: string } | null;
}

/** What a run needs of the team, read once per connection object (one run) and grown as labels are made. */
interface TeamInfo {
  id: string;
  key: string;
  states: LinState[];
  labels: LinLabel[];
  projectId: string | null;
  users: Map<string, string | null>;
}

type GraphQlReply = { data?: unknown; errors?: { message?: unknown; extensions?: { code?: unknown } }[] };

const ISSUE_FIELDS = `id identifier url updatedAt title description
  state { id name type }
  labels(first: 50) { nodes { id name } }
  assignee { email }`;

const TEAM_QUERY = `query SaTeam($key: String!) {
  teams(filter: { key: { eq: $key } }, first: 1) {
    nodes {
      id key
      states(first: 100) { nodes { id name type position } }
      labels(first: 250) { nodes { id name } }
    }
  }
  issueLabels(first: 250, filter: { team: { null: true } }) { nodes { id name } }
}`;

const TEAM_PROJECT_QUERY = `query SaTeamProject($key: String!, $project: String!) {
  teams(filter: { key: { eq: $key } }, first: 1) {
    nodes {
      id key
      states(first: 100) { nodes { id name type position } }
      labels(first: 250) { nodes { id name } }
      projects(first: 2, filter: { name: { eqIgnoreCase: $project } }) { nodes { id name } }
    }
  }
  issueLabels(first: 250, filter: { team: { null: true } }) { nodes { id name } }
}`;

/** Linear answers newest first for `orderBy: createdAt` (verified): an import past the cap leaves the oldest out. */
const ISSUES_QUERY = `query SaIssues($filter: IssueFilter!, $first: Int!, $after: String) {
  issues(filter: $filter, first: $first, after: $after, orderBy: createdAt) {
    nodes { ${ISSUE_FIELDS} }
    pageInfo { hasNextPage endCursor }
  }
}`;

const ISSUE_QUERY = `query SaIssue($id: String!) {
  issue(id: $id) { ${ISSUE_FIELDS} team { key } }
}`;

const CREATE_MUTATION = `mutation SaCreate($input: IssueCreateInput!) {
  issueCreate(input: $input) { success issue { ${ISSUE_FIELDS} } }
}`;

const UPDATE_MUTATION = `mutation SaUpdate($id: String!, $input: IssueUpdateInput!) {
  issueUpdate(id: $id, input: $input) { success issue { ${ISSUE_FIELDS} } }
}`;

const LABEL_MUTATION = `mutation SaLabelCreate($input: IssueLabelCreateInput!) {
  issueLabelCreate(input: $input) { success issueLabel { id name } }
}`;

const USER_QUERY = `query SaUser($email: String!) {
  users(filter: { email: { eqIgnoreCase: $email } }, first: 1) { nodes { id email } }
}`;

export class LinearAdapter implements TrackerAdapter {
  readonly provider = 'linear';
  readonly label = 'Linear';
  private readonly api: string;
  private readonly fetch: typeof globalThis.fetch;
  /** Per connection object: the service reads the connection once per run, so this lives as long as one run. */
  private readonly teams = new WeakMap<AdapterTarget, Promise<TeamInfo>>();

  constructor(opts: LinearOptions = {}) {
    this.api = opts.apiUrl ?? LINEAR_API;
    this.fetch = opts.fetch ?? globalThis.fetch;
  }

  checkTarget(target: string): string | null {
    const project = target.match(TARGET)?.[2];
    const printable = project === undefined || (project.trim() === project && ![...project].some((c) => c < ' '));
    return TARGET.test(target) && printable
      ? null
      : 'target must be a team key, optionally with a project: "TEAM" or "TEAM/Project"';
  }

  owns(target: string, key: string): boolean {
    return ownsIssueKey(this.provider, target, key) && /^\d+$/.test(key.slice(key.lastIndexOf('-') + 1));
  }

  async states(at: AdapterTarget): Promise<TrackerState[]> {
    const team = await this.team(at);
    return team.states.map((s) => ({ name: s.name, role: roleOfType(s.type) }));
  }

  async list(at: AdapterTarget, query: IssueQuery): Promise<TrackerIssue[]> {
    const team = await this.team(at);
    const limit = Math.max(1, Math.min(query.limit ?? MAX_IMPORT, MAX_IMPORT));
    const state = query.state ?? 'open';
    const filter: Record<string, unknown> = {
      team: { id: { eq: team.id } },
      ...(team.projectId ? { project: { id: { eq: team.projectId } } } : {}),
      ...(state === 'all' ? {} : { state: { type: { in: state === 'closed' ? CLOSED_TYPES : OPEN_TYPES } } }),
      ...(query.labels?.length
        ? { and: query.labels.map((l) => ({ labels: { some: { name: { eqIgnoreCase: l } } } })) }
        : {}),
    };
    const out: TrackerIssue[] = [];
    let after: string | null = null;
    do {
      const data: { issues: { nodes: LinIssue[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } } =
        await this.call(at, ISSUES_QUERY, { filter, first: PAGE, after });
      for (const issue of data.issues.nodes) {
        const mine = this.toIssue(issue);
        // The filter is the server's; the query is checked again here, so a looser server never widens an import.
        if (!matchesQuery(mine, query)) continue;
        out.push(mine);
        if (out.length >= limit) break;
      }
      after = data.issues.pageInfo.hasNextPage ? data.issues.pageInfo.endCursor : null;
    } while (after && out.length < limit);
    return out;
  }

  async create(at: AdapterTarget, draft: IssueDraft): Promise<TrackerIssue> {
    const team = await this.team(at);
    const input: Record<string, unknown> = {
      teamId: team.id,
      title: draft.title,
      description: draft.body,
      stateId: this.stateFor(team, draft.state, null).id,
      labelIds: await this.labelIds(at, team, mergeLabels([], draft), []),
      ...(team.projectId ? { projectId: team.projectId } : {}),
    };
    const assignee = await this.assigneeFor(at, team, draft);
    if (assignee !== undefined) input.assigneeId = assignee;
    const data: { issueCreate: { success: boolean; issue: LinIssue | null } } = await this.call(at, CREATE_MUTATION, {
      input,
    });
    if (!data.issueCreate.success || !data.issueCreate.issue)
      throw new TrackerError('invalid', 'Linear refused the change');
    return this.toIssue(data.issueCreate.issue);
  }

  async update(at: AdapterTarget, key: string, draft: IssueDraft): Promise<TrackerIssue> {
    if (!this.owns(at.target, key)) throw new TrackerError('not_found', `issue ${key} is not in ${at.target}`);
    const team = await this.team(at);
    const current = await this.issue(at, key);
    // An identifier that moved to another team is not this connection's any more.
    if (current.team && current.team.key.toUpperCase() !== team.key.toUpperCase()) {
      throw new TrackerError('not_found', `issue ${key} is not in ${at.target}`);
    }
    const labels = current.labels?.nodes ?? [];
    const input: Record<string, unknown> = {
      title: draft.title,
      description: draft.body,
      stateId: this.stateFor(team, draft.state, current.state).id,
      labelIds: await this.labelIds(
        at,
        team,
        mergeLabels(
          labels.map((l) => l.name),
          draft,
        ),
        labels,
      ),
    };
    const assignee = await this.assigneeFor(at, team, draft);
    if (assignee !== undefined) input.assigneeId = assignee;
    const data: { issueUpdate: { success: boolean; issue: LinIssue | null } } = await this.call(at, UPDATE_MUTATION, {
      id: current.id,
      input,
    });
    if (!data.issueUpdate.success || !data.issueUpdate.issue)
      throw new TrackerError('invalid', 'Linear refused the change');
    return this.toIssue(data.issueUpdate.issue);
  }

  private team(at: AdapterTarget): Promise<TeamInfo> {
    let info = this.teams.get(at);
    if (!info) {
      info = this.readTeam(at);
      this.teams.set(at, info);
      // A failed read is not kept: the next call of the run asks again.
      info.catch(() => this.teams.delete(at));
    }
    return info;
  }

  private async readTeam(at: AdapterTarget): Promise<TeamInfo> {
    const problem = this.checkTarget(at.target);
    const m = at.target.match(TARGET);
    if (problem || !m) throw new TrackerError('invalid', problem ?? 'target is malformed');
    const key = m[1]!.toUpperCase();
    const project = m[2] ?? null;
    const data: {
      teams: {
        nodes: {
          id: string;
          key: string;
          states: { nodes: LinState[] };
          labels: { nodes: LinLabel[] };
          projects?: { nodes: { id: string; name: string }[] };
        }[];
      };
      issueLabels: { nodes: LinLabel[] } | null;
    } = await this.call(at, project ? TEAM_PROJECT_QUERY : TEAM_QUERY, project ? { key, project } : { key });
    const team = data.teams.nodes[0];
    if (!team) throw new TrackerError('not_found', `team ${key} not found on Linear`);
    let projectId: string | null = null;
    if (project) {
      const found = team.projects?.nodes ?? [];
      if (found.length !== 1) {
        throw new TrackerError('not_found', `project "${project}" not found in team ${key} on Linear`);
      }
      projectId = found[0]!.id;
    }
    return {
      id: team.id,
      key: team.key,
      // Positions only order states within a type (a team's "In Review" may sit at 1002 after Done at 3): by type first.
      states: [...team.states.nodes].sort((a, b) => typeRank(a.type) - typeRank(b.type) || a.position - b.position),
      labels: [...team.labels.nodes, ...(data.issueLabels?.nodes ?? [])],
      projectId,
      users: new Map(),
    };
  }

  private async issue(at: AdapterTarget, key: string): Promise<LinIssue> {
    const data: { issue: LinIssue | null } = await this.call(at, ISSUE_QUERY, { id: key });
    if (!data.issue) throw new TrackerError('not_found', 'not found on Linear');
    return data.issue;
  }

  /**
   * The workflow state a draft names (without regard to case). A role word ("open", "closed", a status with no mapping
   * row) keeps the issue's state when it has that role, else takes the team's first state of it (by Linear's order).
   */
  private stateFor(team: TeamInfo, state: string, current: LinIssue['state']): { id: string } {
    const named = team.states.find((s) => sameState(s.name, state));
    if (named) return named;
    if (state === 'open' || state === 'closed') {
      if (current && roleOfType(current.type) === state) return current;
      const order = state === 'closed' ? CLOSED_TYPES : ['unstarted', 'backlog', 'triage', 'started'];
      for (const type of order) {
        const hit = team.states.find((s) => s.type === type);
        if (hit) return hit;
      }
    }
    throw new TrackerError('invalid', `"${state}" is not a workflow state of team ${team.key}`);
  }

  /** The ids of the labels an issue should have: kept ones by their id, others by name, a missing one made on the team. */
  private async labelIds(at: AdapterTarget, team: TeamInfo, names: string[], current: LinLabel[]): Promise<string[]> {
    const ids: string[] = [];
    for (const name of names) {
      const known =
        current.find((l) => l.name.toLowerCase() === name.toLowerCase()) ??
        team.labels.find((l) => l.name.toLowerCase() === name.toLowerCase());
      if (known) {
        ids.push(known.id);
        continue;
      }
      const data: { issueLabelCreate: { success: boolean; issueLabel: LinLabel | null } } = await this.call(
        at,
        LABEL_MUTATION,
        { input: { name, teamId: team.id } },
      );
      const made = data.issueLabelCreate.issueLabel;
      if (!data.issueLabelCreate.success || !made) throw new TrackerError('invalid', 'Linear refused the change');
      team.labels.push(made);
      ids.push(made.id);
    }
    return [...new Set(ids)];
  }

  /**
   * The assignee a draft asks for: absent leaves it alone, none unassigns, an e-mail address names a Linear user (one
   * Linear doesn't know leaves the issue's assignee alone). Linear has one assignee; the first address counts.
   */
  private async assigneeFor(at: AdapterTarget, team: TeamInfo, draft: IssueDraft): Promise<string | null | undefined> {
    if (!draft.assignees) return undefined;
    const email = draft.assignees[0];
    if (email === undefined) return null;
    const lower = email.toLowerCase();
    if (!team.users.has(lower)) {
      const data: { users: { nodes: { id: string }[] } } = await this.call(at, USER_QUERY, { email });
      team.users.set(lower, data.users.nodes[0]?.id ?? null);
    }
    return team.users.get(lower) ?? undefined;
  }

  private toIssue(lin: LinIssue): TrackerIssue {
    const state = lin.state ?? { id: '', name: 'open', type: 'unstarted' };
    return {
      key: lin.identifier,
      url: lin.url,
      version: lin.updatedAt,
      title: lin.title,
      body: lin.description ?? '',
      state: state.name,
      stateRole: roleOfType(state.type),
      labels: (lin.labels?.nodes ?? []).map((l) => l.name),
      assignees: lin.assignee?.email ? [lin.assignee.email] : [],
    };
  }

  /**
   * One GraphQL call. Its failures become our own short messages: never the key, never a response body or a GraphQL
   * error message (they may echo what we sent); only Linear's error code is read, to tell the kinds apart.
   */
  private async call<T>(at: AdapterTarget, query: string, variables: Record<string, unknown>): Promise<T> {
    let res: Response;
    try {
      res = await this.fetch(this.api, {
        method: 'POST',
        headers: {
          // A personal API key goes as it is: Linear refuses one sent as "Bearer …" (400, verified). An OAuth token would
          // need "Bearer " (not supported yet).
          Authorization: at.secret,
          'Content-Type': 'application/json',
          'User-Agent': 'smartcards',
        },
        body: JSON.stringify({ query, variables }),
        redirect: 'error',
      });
    } catch {
      throw new TrackerError('unavailable', 'Linear could not be reached');
    }
    if (res.status === 401 || res.status === 403) {
      await res.body?.cancel().catch(() => {});
      throw new TrackerError('auth', 'Linear refused the API key');
    }
    if (res.status === 429) {
      await res.body?.cancel().catch(() => {});
      throw new TrackerError('rate_limited', 'Linear rate limit reached; try again later');
    }
    let json: GraphQlReply | null;
    try {
      json = (await res.json()) as GraphQlReply | null;
    } catch {
      throw new TrackerError('unavailable', `Linear answered ${res.status}`);
    }
    const errors = Array.isArray(json?.errors) ? json.errors : [];
    if (errors.length) {
      const codes = errors.map((e) => (typeof e?.extensions?.code === 'string' ? e.extensions.code : ''));
      if (codes.some((c) => c === 'AUTHENTICATION_ERROR')) throw new TrackerError('auth', 'Linear refused the API key');
      if (codes.some((c) => c === 'FORBIDDEN')) {
        throw new TrackerError('auth', 'Linear refused the API key for this team');
      }
      if (codes.some((c) => c === 'RATELIMITED')) {
        throw new TrackerError('rate_limited', 'Linear rate limit reached; try again later');
      }
      const notFound = errors.some((e) => typeof e?.message === 'string' && /not found/i.test(e.message));
      if (notFound) throw new TrackerError('not_found', 'not found on Linear');
      if (res.status >= 500) throw new TrackerError('unavailable', `Linear answered ${res.status}`);
      throw new TrackerError('invalid', 'Linear refused the request');
    }
    if (!res.ok) throw new TrackerError('unavailable', `Linear answered ${res.status}`);
    if (json === null || typeof json.data !== 'object' || json.data === null) {
      throw new TrackerError('unavailable', 'Linear answered without data');
    }
    return json.data as T;
  }
}
