// A fake GitHub for the e2e suites: the issue routes the GitHub adapter calls, served over an in-memory FakeTracker, so
// the server runs its real GitHub adapter (pointed here by SMARTCARDS_GITHUB_API_URL) and never reaches GitHub.
// Lives under e2e/ so it stays out of anything the server imports. Control routes for the specs:
//   POST /_seed { target, issue }   puts an issue on the tracker as someone there would; answers it
//   POST /_edit { key, patch }      changes one; answers it
//   GET  /_issues?target=owner/repo every issue of a repository, as the fake holds them
// Every issue route needs `Authorization: Bearer <FAKE_GITHUB_TOKEN>`.

import type { TrackerIssue } from '../src/server/trackers/api';
import { FakeTracker } from '../src/server/trackers/fake';

import { FAKE_GITHUB_TOKEN } from './fake-github-token';

const port = Number(process.argv[2] ?? 4038);
const fake = new FakeTracker({ provider: 'github', secret: FAKE_GITHUB_TOKEN, baseUrl: 'https://github.example' });

const asGitHub = (i: TrackerIssue) => ({
  number: Number(i.key.slice(i.key.lastIndexOf('#') + 1)),
  html_url: i.url,
  updated_at: i.version,
  title: i.title,
  body: i.body,
  state: i.state,
  labels: i.labels.map((name) => ({ name })),
  assignees: i.assignees.map((login) => ({ login })),
});

const reply = (value: unknown, status = 200) => Response.json(value, { status });

Bun.serve({
  hostname: '127.0.0.1',
  port,
  async fetch(req) {
    const url = new URL(req.url);
    const path = url.pathname;
    try {
      if (path === '/_seed' && req.method === 'POST') {
        const { target, issue } = (await req.json()) as { target: string; issue: TrackerIssue };
        return reply(fake.seed(target, issue));
      }
      if (path === '/_edit' && req.method === 'POST') {
        const { key, patch } = (await req.json()) as { key: string; patch: Partial<TrackerIssue> };
        return reply(fake.edit(key, patch));
      }
      if (path === '/_issues') return reply(fake.all(url.searchParams.get('target') ?? ''));
      const m = path.match(/^\/repos\/([^/]+)\/([^/]+)\/issues(?:\/(\d+))?$/);
      if (!m) return reply({ message: 'Not Found' }, 404);
      const at = {
        target: `${decodeURIComponent(m[1]!)}/${decodeURIComponent(m[2]!)}`,
        secret: (req.headers.get('authorization') ?? '').replace(/^Bearer /, ''),
      };
      const number = m[3];
      if (number === undefined && req.method === 'GET') {
        const labels = url.searchParams.get('labels');
        const issues = await fake.list(at, {
          state: (url.searchParams.get('state') ?? 'open') as 'open' | 'closed' | 'all',
          ...(labels ? { labels: labels.split(',') } : {}),
        });
        return reply(issues.map(asGitHub));
      }
      const draftOf = (b: Record<string, unknown>, current?: TrackerIssue) => ({
        title: (b.title as string | undefined) ?? current?.title ?? '',
        body: (b.body as string | undefined) ?? current?.body ?? '',
        state: ((b.state as string | undefined) ?? current?.state ?? 'open') as 'open' | 'closed',
        // GitHub sets the labels it is sent: the fake is told every label it holds is managed.
        labels: (b.labels as string[] | undefined) ?? current?.labels ?? [],
        managedLabels: [...(current?.labels ?? []), ...((b.labels as string[] | undefined) ?? [])],
        ...(b.assignees ? { assignees: b.assignees as string[] } : {}),
      });
      if (number === undefined && req.method === 'POST') {
        const made = await fake.create(at, draftOf((await req.json()) as Record<string, unknown>));
        return reply(asGitHub(made), 201);
      }
      const key = `${at.target}#${number}`;
      if (req.method === 'GET') {
        await fake.list(at, { state: 'all', limit: 1 }); // checks the token
        const issue = fake.get(key);
        return issue ? reply(asGitHub(issue)) : reply({ message: 'Not Found' }, 404);
      }
      if (req.method === 'PATCH') {
        const current = fake.get(key);
        if (!current) return reply({ message: 'Not Found' }, 404);
        const updated = await fake.update(at, key, draftOf((await req.json()) as Record<string, unknown>, current));
        return reply(asGitHub(updated));
      }
      return reply({ message: 'Not Found' }, 404);
    } catch (e) {
      const kind = (e as { kind?: string }).kind;
      return reply({ message: 'error' }, kind === 'auth' ? 401 : kind === 'not_found' ? 404 : 500);
    }
  },
});
console.log(`fake GitHub on http://127.0.0.1:${port}`);
