/**
 * Once a second, POSTs a harmless note.add and times the answer. Run as its own process by performance-crowd.spec.ts,
 * so a busy test runner (twenty browsers' worth of automation) cannot make the server look slow. Stops on SIGTERM and
 * prints `{ times: number[], failures: string[] }` as JSON.
 * The admin's personal token comes in PROBE_TOKEN.
 *   bun e2e/probe-round-trips.ts <api base url> <board id> <card id>
 */
const [base, board, cardId] = process.argv.slice(2) as [string, string, string];
const times: number[] = [];
const failures: string[] = [];
let running = true;

process.on('SIGTERM', () => {
  running = false;
});

for (let n = 0; running; n++) {
  const started = performance.now();
  try {
    const res = await fetch(`${base}/api/boards/${board}/commands`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env.PROBE_TOKEN}` },
      body: JSON.stringify({
        command: { type: 'note.add', cardId, text: `probe ${n}` },
        actor: { kind: 'person', personId: 'u-admin' },
      }),
    });
    if (res.ok) times.push(performance.now() - started);
    else failures.push(`probe ${n}: ${res.status}`);
  } catch (e) {
    failures.push(`probe ${n}: ${String(e)}`);
  }
  await new Promise((r) => setTimeout(r, 1000));
}
console.log(JSON.stringify({ times, failures }));
