// A fake Linear for tests: the GraphQL operations the Linear adapter sends, answered over an in-memory FakeTracker with
// team keys ("MEM-1"). It reads each operation by its name and variables, not by parsing GraphQL, so it checks what the
// adapter sends and reads, not that the query text matches Linear's schema (the design's manual check covers that).
// What it does answer follows what Linear was seen to do on 2026-11-16 (the design's "Verified against Linear"): its error
// statuses and codes, newest issues first, a Duplicate state, positions that order states only within a type,
// descriptions rewritten into Linear's own Markdown, and an update that changes nothing keeping `updatedAt`.
// `linear.test.ts` injects its `fetch`; `e2e/fake-linear.ts` serves it over HTTP for the e2e suites.

import type { TrackerState } from '../../shared/trackers';
import { MAX_IMPORT, TrackerError, type TrackerIssue } from './api';
import { FakeTracker } from './fake';

/**
 * A Linear team's workflow, in Linear's order, with each state's type and position. As on a real team, positions order
 * states only within a type: a state added later ("In Review") has a position past the closed ones.
 */
export const LINEAR_STATES: readonly { name: string; type: string; position: number }[] = [
  { name: 'Backlog', type: 'backlog', position: 0 },
  { name: 'Todo', type: 'unstarted', position: 1 },
  { name: 'In Progress', type: 'started', position: 2 },
  { name: 'In Review', type: 'started', position: 1002 },
  { name: 'Done', type: 'completed', position: 3 },
  { name: 'Canceled', type: 'canceled', position: 4 },
  { name: 'Duplicate', type: 'duplicate', position: 5 },
];

const roleOf = (type: string) => (['completed', 'canceled', 'duplicate'].includes(type) ? 'closed' : 'open');

/**
 * Some of the rewrites Linear makes to a Markdown description it is sent (seen on 2026-11-16; it makes many more):
 * line endings, `__strong__` and `_em_`, `-` and `+` bullets, `1)` lists, blank-line runs, and the ends trimmed.
 */
export function linearMarkdown(body: string): string {
  return body
    .replace(/\r\n?/g, '\n')
    .replace(/__([^_\n]+)__/g, '**$1**')
    .replace(/(^|[\s(])_([^_\n]+)_(?=$|[\s).,;:!?])/gm, '$1*$2*')
    .replace(/^(\s*)[-+] (?!\[[ xX]\])/gm, '$1* ')
    .replace(/^(\s*\d+)\) /gm, '$1. ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-');

type Variables = Record<string, unknown>;
interface Reply {
  status: number;
  json: unknown;
}

export class FakeLinear {
  readonly tracker: FakeTracker;
  private readonly teams = new Map<string, { id: string; key: string; projects: { id: string; name: string }[] }>();
  private readonly labels = new Map<string, { id: string; name: string }>();
  private readonly users = new Map<string, string>();
  private readonly projects = new Map<string, string>();
  private failure: 'rate_limited' | 'auth' | 'unavailable' | null = null;
  /** Every operation's name, in order: what tests assert on. */
  readonly operations: string[] = [];

  constructor(private readonly opts: { apiKey: string; baseUrl?: string }) {
    const states: TrackerState[] = LINEAR_STATES.map((s) => ({ name: s.name, role: roleOf(s.type) }));
    this.tracker = new FakeTracker({
      provider: 'linear',
      keys: 'team',
      states,
      baseUrl: opts.baseUrl ?? 'https://linear.example',
    });
  }

  addTeam(key: string, projects: string[] = []) {
    this.teams.set(key.toUpperCase(), {
      id: `team-${slug(key)}`,
      key: key.toUpperCase(),
      projects: projects.map((name) => ({ id: `project-${slug(name)}`, name })),
    });
  }

  addUser(email: string) {
    this.users.set(email.toLowerCase(), `user-${slug(email)}`);
  }

  /** Puts an issue in a team (and project) as someone on Linear would. */
  seed(team: string, issue: Partial<TrackerIssue> & { title: string }, project?: string): TrackerIssue {
    for (const l of issue.labels ?? []) this.label(l);
    const made = this.tracker.seed(team.toUpperCase(), issue);
    if (project) this.projects.set(made.key, project);
    return made;
  }

  projectOf(key: string): string | null {
    return this.projects.get(key) ?? null;
  }

  /** The next operation fails as Linear would: rate limited, a refused key, or a server error. */
  failNext(kind: 'rate_limited' | 'auth' | 'unavailable') {
    this.failure = kind;
  }

  /** A `fetch` that answers the adapter's requests. */
  readonly fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    const body = JSON.parse(String(init?.body ?? '{}')) as { query?: string; variables?: Variables };
    const r = await this.handle(body, headers.get('authorization') ?? '');
    return Response.json(r.json, { status: r.status });
  }) as typeof globalThis.fetch;

  async handle(body: { query?: string; variables?: Variables }, authorization: string): Promise<Reply> {
    const name = body.query?.match(/^\s*(?:query|mutation)\s+(\w+)/)?.[1] ?? '';
    this.operations.push(name);
    // Errors echo what was sent, as some APIs do: the adapter must never pass them on.
    const echo = `${authorization} ${JSON.stringify(body.variables ?? {})}`;
    const failure = this.failure;
    this.failure = null;
    if (failure === 'unavailable') return { status: 503, json: { error: `upstream down ${echo}` } };
    if (failure === 'rate_limited') return gqlError(400, `Rate limit exceeded ${echo}`, 'RATELIMITED');
    // An API key sent as a Bearer token is refused as bad input, not as a bad key.
    if (authorization.startsWith('Bearer ') && authorization.slice(7) === this.opts.apiKey) {
      return gqlError(400, `It looks like you're trying to use an API key as a Bearer token ${echo}`, 'INPUT_ERROR');
    }
    if (failure === 'auth' || authorization !== this.opts.apiKey) {
      return gqlError(401, `Authentication required, not authenticated ${echo}`, 'AUTHENTICATION_ERROR');
    }
    const v = body.variables ?? {};
    try {
      return { status: 200, json: { data: await this.operation(name, v) } };
    } catch (e) {
      // An unknown entity is HTTP 200 with null data and the error beside it.
      if (e instanceof TrackerError && e.kind === 'not_found') {
        const r = gqlError(200, `Entity not found: Issue ${echo}`, 'INPUT_ERROR');
        return { status: 200, json: { ...(r.json as object), data: null } };
      }
      if (e instanceof TrackerError && e.kind === 'rate_limited')
        return gqlError(400, `Rate limited ${echo}`, 'RATELIMITED');
      return gqlError(400, `Argument Validation Error ${echo}`, 'INPUT_ERROR');
    }
  }

  private async operation(name: string, v: Variables): Promise<unknown> {
    const at = (team: string) => ({ target: team, secret: '' });
    switch (name) {
      case 'SaTeam':
      case 'SaTeamProject': {
        const team = this.teams.get(String(v.key));
        const project = typeof v.project === 'string' ? v.project.toLowerCase() : null;
        return {
          teams: {
            nodes: team
              ? [
                  {
                    id: team.id,
                    key: team.key,
                    // In no particular order, as Linear sends them.
                    states: {
                      nodes: [...LINEAR_STATES]
                        .reverse()
                        .map((s) => ({ ...this.stateNode(s.name), position: s.position })),
                    },
                    labels: { nodes: [...this.labels.values()] },
                    ...(name === 'SaTeamProject'
                      ? { projects: { nodes: team.projects.filter((p) => p.name.toLowerCase() === project) } }
                      : {}),
                  },
                ]
              : [],
          },
          issueLabels: { nodes: [] },
        };
      }
      case 'SaIssues': {
        const filter = v.filter as {
          team: { id: { eq: string } };
          project?: { id: { eq: string } };
          state?: { type: { in: string[] } };
          and?: { labels: { some: { name: { eqIgnoreCase: string } } } }[];
        };
        const team = [...this.teams.values()].find((t) => t.id === filter.team.id.eq);
        if (!team) return { issues: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } };
        const project = team.projects.find((p) => p.id === filter.project?.id.eq)?.name;
        const types = filter.state?.type.in;
        const wanted = (filter.and ?? []).map((x) => x.labels.some.name.eqIgnoreCase.toLowerCase());
        // Newest first, as Linear answers `orderBy: createdAt`.
        const all = (await this.tracker.list(at(team.key), { state: 'all', limit: MAX_IMPORT }))
          .reverse()
          .filter(
            (i) =>
              (!filter.project || this.projects.get(i.key) === project) &&
              (!types || types.includes(this.typeOf(i.state))) &&
              wanted.every((l) => i.labels.some((x) => x.toLowerCase() === l)),
          );
        const start = typeof v.after === 'string' ? Number(v.after) : 0;
        const first = Number(v.first);
        const page = all.slice(start, start + first);
        const end = start + page.length;
        return {
          issues: {
            nodes: page.map((i) => this.node(i)),
            pageInfo: { hasNextPage: end < all.length, endCursor: end < all.length ? String(end) : null },
          },
        };
      }
      case 'SaIssue': {
        const issue = this.tracker.get(String(v.id));
        if (!issue) throw new TrackerError('not_found', 'not found');
        return { issue: { ...this.node(issue), team: { key: issue.key.slice(0, issue.key.lastIndexOf('-')) } } };
      }
      case 'SaCreate': {
        const input = v.input as Record<string, unknown>;
        const team = [...this.teams.values()].find((t) => t.id === input.teamId);
        if (!team) throw new TrackerError('invalid', 'no team');
        const made = await this.tracker.create(at(team.key), {
          title: String(input.title),
          body: linearMarkdown(String(input.description ?? '')),
          state: this.stateName(String(input.stateId)),
          labels: this.labelNames(input.labelIds),
          managedLabels: [],
          ...(input.assigneeId !== undefined ? { assignees: this.emails(input.assigneeId) } : {}),
        });
        const project = team.projects.find((p) => p.id === input.projectId);
        if (project) this.projects.set(made.key, project.name);
        return { issueCreate: { success: true, issue: this.node(made) } };
      }
      case 'SaUpdate': {
        const key = String(v.id).replace(/^issue-/, '');
        const current = this.tracker.get(key);
        if (!current) throw new TrackerError('not_found', 'not found');
        const input = v.input as Record<string, unknown>;
        const labels = input.labelIds === undefined ? current.labels : this.labelNames(input.labelIds);
        const team = key.slice(0, key.lastIndexOf('-'));
        const next = {
          title: String(input.title ?? current.title),
          body: input.description === undefined ? current.body : linearMarkdown(String(input.description)),
          state: input.stateId === undefined ? current.state : this.stateName(String(input.stateId)),
          labels,
          assignees: input.assigneeId !== undefined ? this.emails(input.assigneeId) : current.assignees,
        };
        const same = (a: string[], b: string[]) => [...a].sort().join('\n') === [...b].sort().join('\n');
        // An update that changes nothing leaves the issue, `updatedAt` included, as it was.
        if (
          next.title === current.title &&
          next.body === current.body &&
          next.state === current.state &&
          same(next.labels, current.labels) &&
          same(next.assignees, current.assignees)
        ) {
          return { issueUpdate: { success: true, issue: this.node(current) } };
        }
        const updated = await this.tracker.update(at(team), key, {
          ...next,
          // Linear sets the labels it is sent: every label the issue holds is managed.
          managedLabels: [...current.labels, ...labels],
          ...(input.assigneeId !== undefined ? { assignees: next.assignees } : {}),
        });
        return { issueUpdate: { success: true, issue: this.node(updated) } };
      }
      case 'SaLabelCreate': {
        const input = v.input as { name: string };
        return { issueLabelCreate: { success: true, issueLabel: this.label(input.name) } };
      }
      case 'SaUser': {
        const id = this.users.get(String(v.email).toLowerCase());
        return { users: { nodes: id ? [{ id, email: String(v.email) }] : [] } };
      }
      default:
        throw new TrackerError('invalid', `unknown operation ${name}`);
    }
  }

  private label(name: string) {
    const known = this.labels.get(name.toLowerCase());
    if (known) return known;
    const made = { id: `label-${slug(name)}`, name };
    this.labels.set(name.toLowerCase(), made);
    return made;
  }

  private labelNames(ids: unknown): string[] {
    const list = Array.isArray(ids) ? ids : [];
    return [...this.labels.values()].filter((l) => list.includes(l.id)).map((l) => l.name);
  }

  private emails(id: unknown): string[] {
    if (id === null) return [];
    const hit = [...this.users.entries()].find(([, uid]) => uid === id);
    return hit ? [hit[0]] : [];
  }

  private stateNode(name: string) {
    const s = LINEAR_STATES.find((x) => x.name.toLowerCase() === name.toLowerCase()) ?? LINEAR_STATES[1]!;
    return { id: `state-${slug(s.name)}`, name: s.name, type: s.type };
  }

  private stateName(id: string): string {
    const s = LINEAR_STATES.find((x) => `state-${slug(x.name)}` === id);
    if (!s) throw new TrackerError('invalid', 'no state');
    return s.name;
  }

  private typeOf(state: string): string {
    return this.stateNode(state).type;
  }

  private node(i: TrackerIssue) {
    return {
      id: `issue-${i.key}`,
      identifier: i.key,
      url: i.url,
      updatedAt: i.version,
      title: i.title,
      description: i.body,
      state: this.stateNode(i.state),
      labels: { nodes: i.labels.map((l) => this.label(l)) },
      assignee: i.assignees[0] ? { email: i.assignees[0] } : null,
    };
  }
}

const gqlError = (status: number, message: string, code: string): Reply => ({
  status,
  json: { errors: [{ message, extensions: { code, statusCode: status === 200 ? 400 : status, userError: true } }] },
});
