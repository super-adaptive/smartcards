// The GitHub adapter against a mocked fetch only: no test reaches api.github.com.
import { describe, expect, test } from 'vitest';
import { TrackerError } from './api';
import { GitHubAdapter } from './github';

interface Call {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: unknown;
}

const SECRET = 'ghp_test_secret_value';
const at = { target: 'acme/web', secret: SECRET };

const ghIssue = (n: number, over: Record<string, unknown> = {}) => ({
  number: n,
  html_url: `https://github.com/acme/web/issues/${n}`,
  updated_at: `2026-11-14T09:00:0${n % 10}Z`,
  title: `Issue ${n}`,
  body: null,
  state: 'open',
  labels: [{ name: 'bug' }, 'status:review'],
  assignees: [{ login: 'ann' }],
  ...over,
});

/** A fetch that answers from a list of responses in order and records every request. */
function mockFetch(responses: (Response | Error)[]) {
  const calls: Call[] = [];
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    calls.push({
      method: init?.method ?? 'GET',
      url: String(input),
      headers,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    const next = responses.shift();
    if (!next) throw new Error('unexpected request');
    if (next instanceof Error) throw next;
    return next;
  };
  return { fetch: fetch as typeof globalThis.fetch, calls };
}
const json = (value: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json', ...headers } });

describe('GitHubAdapter', () => {
  test('checks targets', () => {
    const gh = new GitHubAdapter();
    expect(gh.checkTarget('acme/web')).toBeNull();
    expect(gh.checkTarget('acme/web.site_2')).toBeNull();
    expect(gh.checkTarget('acme')).toMatch(/owner\/repo/);
    expect(gh.checkTarget('../x/y')).toMatch(/owner\/repo/);
    expect(gh.checkTarget('a/b/c')).toMatch(/owner\/repo/);
  });

  test('lists issues page by page, skips pull requests and maps the fields', async () => {
    const { fetch, calls } = mockFetch([
      json([ghIssue(1), ghIssue(2, { pull_request: {} })], 200, {
        link: '<https://api.example/repos/acme/web/issues?page=2>; rel="next", <https://api.example/repos/acme/web/issues?page=9>; rel="last"',
      }),
      json([ghIssue(3, { state: 'closed', body: 'Steps', assignees: [] })]),
    ]);
    const gh = new GitHubAdapter({ apiUrl: 'https://api.example', fetch });
    const issues = await gh.list(at, { state: 'all', labels: ['bug', 'p1'] });
    expect(issues).toEqual([
      {
        key: 'acme/web#1',
        url: 'https://github.com/acme/web/issues/1',
        version: '2026-11-14T09:00:01Z',
        title: 'Issue 1',
        body: '',
        state: 'open',
        stateRole: 'open',
        labels: ['bug', 'status:review'],
        assignees: ['ann'],
      },
      expect.objectContaining({ key: 'acme/web#3', state: 'closed', body: 'Steps', assignees: [] }),
    ]);
    const first = new URL(calls[0]!.url);
    expect(first.origin + first.pathname).toBe('https://api.example/repos/acme/web/issues');
    expect(Object.fromEntries(first.searchParams)).toEqual({ state: 'all', labels: 'bug,p1', per_page: '100' });
    expect(calls[1]!.url).toBe('https://api.example/repos/acme/web/issues?page=2');
    expect(calls[0]!.headers.authorization).toBe(`Bearer ${SECRET}`);
    expect(calls[0]!.headers.accept).toBe('application/vnd.github+json');
    expect(calls[0]!.headers['x-github-api-version']).toBe('2022-11-28');
  });

  test('stops at the limit and never follows a next link to another host', async () => {
    const { fetch, calls } = mockFetch([
      json([ghIssue(1), ghIssue(2)], 200, { link: '<https://evil.example/steal>; rel="next"' }),
    ]);
    const gh = new GitHubAdapter({ apiUrl: 'https://api.example', fetch });
    expect((await gh.list(at, { limit: 5 })).map((i) => i.key)).toEqual(['acme/web#1', 'acme/web#2']);
    expect(calls).toHaveLength(1);
    const { fetch: f2 } = mockFetch([
      json([ghIssue(1), ghIssue(2)], 200, { link: '<https://api.example/x?page=2>; rel="next"' }),
    ]);
    expect(await new GitHubAdapter({ apiUrl: 'https://api.example', fetch: f2 }).list(at, { limit: 1 })).toHaveLength(
      1,
    );
  });

  test('creates an issue, then closes it when the draft is closed', async () => {
    const { fetch, calls } = mockFetch([
      json(ghIssue(7, { labels: [{ name: 'bug' }] }), 201),
      json(ghIssue(7, { state: 'closed', labels: [{ name: 'bug' }], updated_at: '2026-11-14T10:00:00Z' })),
    ]);
    const gh = new GitHubAdapter({ fetch });
    const made = await gh.create(at, {
      title: 'New',
      body: 'Body',
      state: 'closed',
      labels: ['bug'],
      managedLabels: ['bug', 'feature'],
      assignees: ['ann'],
    });
    expect(made).toMatchObject({ key: 'acme/web#7', state: 'closed', version: '2026-11-14T10:00:00Z' });
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      'POST https://api.github.com/repos/acme/web/issues',
      'PATCH https://api.github.com/repos/acme/web/issues/7',
    ]);
    expect(calls[0]!.body).toEqual({ title: 'New', body: 'Body', labels: ['bug'], assignees: ['ann'] });
    expect(calls[1]!.body).toEqual({ state: 'closed' });
  });

  test('updates an issue, keeping the labels the mapping does not manage', async () => {
    const { fetch, calls } = mockFetch([
      json(ghIssue(4, { labels: [{ name: 'bug' }, { name: 'customer' }, { name: 'status:review' }] })),
      json(ghIssue(4, { title: 'Renamed', updated_at: '2026-11-14T11:00:00Z' })),
    ]);
    const gh = new GitHubAdapter({ fetch });
    const out = await gh.update(at, 'acme/web#4', {
      title: 'Renamed',
      body: '',
      state: 'open',
      labels: ['feature'],
      managedLabels: ['bug', 'feature', 'status:review'],
    });
    expect(out.version).toBe('2026-11-14T11:00:00Z');
    expect(calls[0]!.url).toBe('https://api.github.com/repos/acme/web/issues/4');
    expect(calls[1]).toMatchObject({
      method: 'PATCH',
      body: { title: 'Renamed', body: '', state: 'open', labels: ['customer', 'feature'] },
    });
    expect(calls[1]!.body).not.toHaveProperty('assignees');
  });

  test('refuses to update a pull request (security review): only the GET is made', async () => {
    const { fetch, calls } = mockFetch([json(ghIssue(5, { pull_request: { url: 'x' } }))]);
    const gh = new GitHubAdapter({ fetch });
    const draft = { title: 'x', body: '', state: 'closed' as const, labels: [], managedLabels: [] };
    const err = (await gh.update(at, 'acme/web#5', draft).catch((e) => e)) as TrackerError;
    expect(err).toBeInstanceOf(TrackerError);
    expect(err.kind).toBe('invalid');
    expect(err.message).toMatch(/pull request/);
    expect(calls.map((c) => c.method)).toEqual(['GET']);
  });

  test('refuses to update an issue of another repository', async () => {
    const { fetch, calls } = mockFetch([]);
    const gh = new GitHubAdapter({ fetch });
    const draft = { title: 'x', body: '', state: 'open' as const, labels: [], managedLabels: [] };
    await expect(gh.update(at, 'other/repo#4', draft)).rejects.toMatchObject({ kind: 'not_found' });
    expect(calls).toHaveLength(0);
  });

  test.each([
    [401, {}, 'auth', /refused the credential/],
    [403, { 'x-ratelimit-remaining': '0' }, 'rate_limited', /rate limit/],
    [403, {}, 'auth', /refused/],
    [404, {}, 'not_found', /not found/],
    [422, {}, 'invalid', /refused the change/],
    [502, {}, 'unavailable', /answered 502/],
  ] as const)('a %i answers %s without the secret or the body', async (status, headers, kind, message) => {
    const { fetch } = mockFetch([json({ message: `token ${SECRET} is bad` }, status, headers)]);
    const gh = new GitHubAdapter({ fetch });
    const err = (await gh.list(at, {}).catch((e) => e)) as TrackerError;
    expect(err).toBeInstanceOf(TrackerError);
    expect(err.kind).toBe(kind);
    expect(err.message).toMatch(message);
    expect(err.message).not.toContain(SECRET);
  });

  test('a network failure is unavailable, without the secret', async () => {
    const { fetch } = mockFetch([new Error(`connect failed with ${SECRET}`)]);
    const err = (await new GitHubAdapter({ fetch }).list(at, {}).catch((e) => e)) as TrackerError;
    expect(err.kind).toBe('unavailable');
    expect(err.message).not.toContain(SECRET);
  });
});
