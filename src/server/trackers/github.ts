// GitHub issues over the REST API (v3) with a personal token. The API base is server configuration
// (`SMARTCARDS_GITHUB_API_URL`), never a connection's, so a board admin can't point the server's requests elsewhere.

import { ownsIssueKey, type TrackerState } from '../../shared/trackers';
import {
  type AdapterTarget,
  type IssueDraft,
  type IssueQuery,
  MAX_IMPORT,
  mergeLabels,
  OPEN_CLOSED,
  type TrackerAdapter,
  TrackerError,
  type TrackerIssue,
} from './api';

export const GITHUB_API = 'https://api.github.com';
const TARGET = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;
const PAGE = 100;

export interface GitHubOptions {
  apiUrl?: string;
  fetch?: typeof globalThis.fetch;
}

interface GhIssue {
  number: number;
  html_url: string;
  updated_at: string;
  title: string;
  body: string | null;
  state: string;
  labels: (string | { name?: string })[];
  assignees?: { login: string }[] | null;
  pull_request?: unknown;
}

export class GitHubAdapter implements TrackerAdapter {
  readonly provider = 'github';
  readonly label = 'GitHub';
  private readonly api: string;
  private readonly fetch: typeof globalThis.fetch;

  constructor(opts: GitHubOptions = {}) {
    this.api = (opts.apiUrl ?? GITHUB_API).replace(/\/+$/, '');
    this.fetch = opts.fetch ?? globalThis.fetch;
  }

  checkTarget(target: string): string | null {
    return TARGET.test(target) && !target.includes('..') ? null : 'target must be "owner/repo"';
  }

  owns(target: string, key: string): boolean {
    return ownsIssueKey(this.provider, target, key);
  }

  /** GitHub's issues are open or closed; statuses are told apart by labels. */
  async states(): Promise<TrackerState[]> {
    return OPEN_CLOSED.map((s) => ({ ...s }));
  }

  async list(at: AdapterTarget, query: IssueQuery): Promise<TrackerIssue[]> {
    const limit = Math.max(1, Math.min(query.limit ?? MAX_IMPORT, MAX_IMPORT));
    const params = new URLSearchParams({ state: query.state ?? 'open' });
    if (query.labels?.length) params.set('labels', query.labels.join(','));
    params.set('per_page', String(PAGE));
    let url: string | null = `${this.repo(at)}/issues?${params}`;
    const out: TrackerIssue[] = [];
    while (url && out.length < limit) {
      const res = await this.call(at, 'GET', url);
      const page = (await res.json()) as GhIssue[];
      for (const issue of page) {
        if (issue.pull_request !== undefined) continue;
        out.push(this.toIssue(at, issue));
        if (out.length >= limit) break;
      }
      url = this.nextPage(res.headers.get('link'));
    }
    return out;
  }

  async create(at: AdapterTarget, draft: IssueDraft): Promise<TrackerIssue> {
    const body = {
      title: draft.title,
      body: draft.body,
      labels: mergeLabels([], draft),
      ...(draft.assignees ? { assignees: draft.assignees } : {}),
    };
    const res = await this.call(at, 'POST', `${this.repo(at)}/issues`, body);
    let made = (await res.json()) as GhIssue;
    // GitHub opens every new issue; a closed draft is closed right after.
    if (closedState(draft.state)) {
      const closed = await this.call(at, 'PATCH', `${this.repo(at)}/issues/${made.number}`, { state: 'closed' });
      made = (await closed.json()) as GhIssue;
    }
    return this.toIssue(at, made);
  }

  async update(at: AdapterTarget, key: string, draft: IssueDraft): Promise<TrackerIssue> {
    const number = this.numberOf(at, key);
    const url = `${this.repo(at)}/issues/${number}`;
    const current = (await (await this.call(at, 'GET', url)).json()) as GhIssue;
    // GitHub's issues route also edits pull requests; an export never does (security review).
    if (current.pull_request !== undefined && current.pull_request !== null) {
      throw new TrackerError('invalid', `${key} is a pull request, not an issue`);
    }
    const body = {
      title: draft.title,
      body: draft.body,
      state: closedState(draft.state) ? 'closed' : 'open',
      labels: mergeLabels(labelNames(current), draft),
      ...(draft.assignees ? { assignees: draft.assignees } : {}),
    };
    return this.toIssue(at, (await (await this.call(at, 'PATCH', url, body)).json()) as GhIssue);
  }

  private repo(at: AdapterTarget): string {
    const problem = this.checkTarget(at.target);
    if (problem) throw new TrackerError('invalid', problem);
    const [owner, name] = at.target.split('/') as [string, string];
    return `${this.api}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
  }

  private numberOf(at: AdapterTarget, key: string): number {
    const prefix = `${at.target}#`;
    const n = key.startsWith(prefix) ? Number(key.slice(prefix.length)) : Number.NaN;
    if (!Number.isInteger(n) || n < 1) throw new TrackerError('not_found', `issue ${key} is not in ${at.target}`);
    return n;
  }

  /** The next page, only when it is on the API's own origin: a header can't send the token elsewhere. */
  private nextPage(link: string | null): string | null {
    const next = link?.split(',').find((part) => /rel="next"/.test(part));
    const url = next?.match(/<([^>]+)>/)?.[1];
    if (!url) return null;
    try {
      return new URL(url).origin === new URL(this.api).origin ? url : null;
    } catch {
      return null;
    }
  }

  private toIssue(at: AdapterTarget, gh: GhIssue): TrackerIssue {
    return {
      key: `${at.target}#${gh.number}`,
      url: gh.html_url,
      version: gh.updated_at,
      title: gh.title,
      body: gh.body ?? '',
      state: gh.state === 'closed' ? 'closed' : 'open',
      stateRole: gh.state === 'closed' ? 'closed' : 'open',
      labels: labelNames(gh),
      assignees: (gh.assignees ?? []).map((a) => a.login),
    };
  }

  private async call(at: AdapterTarget, method: string, url: string, body?: unknown): Promise<Response> {
    let res: Response;
    try {
      res = await this.fetch(url, {
        method,
        headers: {
          Authorization: `Bearer ${at.secret}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'smartcards',
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        redirect: 'error',
      });
    } catch {
      throw new TrackerError('unavailable', 'GitHub could not be reached');
    }
    if (res.ok) return res;
    // Never the body: it may echo what we sent.
    await res.body?.cancel().catch(() => {});
    if (res.status === 401) throw new TrackerError('auth', 'GitHub refused the credential');
    if (res.status === 403 || res.status === 429) {
      if (res.headers.get('x-ratelimit-remaining') === '0' || res.status === 429) {
        throw new TrackerError('rate_limited', 'GitHub rate limit reached; try again later');
      }
      throw new TrackerError('auth', 'GitHub refused the credential for this repository');
    }
    if (res.status === 404 || res.status === 410) throw new TrackerError('not_found', 'not found on GitHub');
    if (res.status === 422) throw new TrackerError('invalid', 'GitHub refused the change');
    throw new TrackerError('unavailable', `GitHub answered ${res.status}`);
  }
}

const closedState = (state: string) => state.toLowerCase() === 'closed';

function labelNames(gh: Pick<GhIssue, 'labels'>): string[] {
  return (gh.labels ?? []).map((l) => (typeof l === 'string' ? l : (l.name ?? ''))).filter((l) => l !== '');
}
