// A fake Linear for the e2e suites: its GraphQL endpoint (POST /graphql), answered by FakeLinear over an in-memory
// tracker, so the server runs its real Linear adapter (pointed here by SMARTCARDS_LINEAR_API_URL) and never reaches
// Linear. Lives under e2e/ so it stays out of anything the server imports. Control routes for the specs:
//   POST /_team { key, projects? }            makes a team (and its projects)
//   POST /_seed { team, issue, project? }     puts an issue in a team as someone there would; answers it
//   POST /_edit { key, patch }                changes one; answers it
//   GET  /_issues?team=MEM                    every issue of a team, as the fake holds them, with its project
// The GraphQL endpoint needs `Authorization: <FAKE_LINEAR_KEY>`.

import type { TrackerIssue } from '../src/server/trackers/api';
import { FakeLinear } from '../src/server/trackers/fakeLinear';
import { FAKE_LINEAR_KEY } from './fake-linear-token';

const port = Number(process.argv[2] ?? 4039);
const linear = new FakeLinear({ apiKey: FAKE_LINEAR_KEY, baseUrl: 'https://linear.example' });
const reply = (value: unknown, status = 200) => Response.json(value, { status });

Bun.serve({
  hostname: '127.0.0.1',
  port,
  async fetch(req) {
    const url = new URL(req.url);
    const path = url.pathname;
    if (path === '/graphql' && req.method === 'POST') {
      const r = await linear.handle(
        (await req.json()) as { query?: string; variables?: Record<string, unknown> },
        req.headers.get('authorization') ?? '',
      );
      return reply(r.json, r.status);
    }
    if (path === '/_team' && req.method === 'POST') {
      const { key, projects } = (await req.json()) as { key: string; projects?: string[] };
      linear.addTeam(key, projects ?? []);
      return reply({ ok: true });
    }
    if (path === '/_seed' && req.method === 'POST') {
      const { team, issue, project } = (await req.json()) as {
        team: string;
        issue: TrackerIssue;
        project?: string;
      };
      return reply(linear.seed(team, issue, project));
    }
    if (path === '/_edit' && req.method === 'POST') {
      const { key, patch } = (await req.json()) as { key: string; patch: Partial<TrackerIssue> };
      return reply(linear.tracker.edit(key, patch));
    }
    if (path === '/_issues') {
      const issues = linear.tracker.all((url.searchParams.get('team') ?? '').toUpperCase());
      return reply(issues.map((i) => ({ ...i, project: linear.projectOf(i.key) })));
    }
    return reply({ message: 'Not Found' }, 404);
  },
});
console.log(`fake Linear on http://127.0.0.1:${port}`);
