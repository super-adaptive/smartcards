// Records a feature demo: `bun run demo <name>` runs e2e/demo/<name>.demo.ts and converts the video to <main checkout>/demo-output/<name>.mp4.
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

const name = process.argv[2];
if (!name) {
  console.error('usage: bun run demo <name>   (runs e2e/demo/<name>.demo.ts)');
  process.exit(1);
}
if (!Bun.which('ffmpeg')) {
  console.error('ffmpeg is not installed: install it (e.g. `brew install ffmpeg`) to convert the recording to mp4.');
  process.exit(1);
}

const test = Bun.spawnSync(['bunx', 'playwright', 'test', '--project=demo', `e2e/demo/${name}.demo.ts`], {
  env: { ...process.env, DEMO: '1' },
  stdio: ['inherit', 'inherit', 'inherit'],
});
if (test.exitCode !== 0) {
  console.error(`the demo test for "${name}" failed (exit ${test.exitCode}); no video was converted.`);
  process.exit(test.exitCode ?? 1);
}

// The mp4 goes to the main checkout, not this worktree: feature work runs in worktrees that ship-it deletes, and
// demo-output/ is git-ignored, so a video written here would go with the worktree.
const commonDir = Bun.spawnSync(['git', 'rev-parse', '--path-format=absolute', '--git-common-dir'])
  .stdout.toString()
  .trim();
const outDir = commonDir ? join(dirname(commonDir), 'demo-output') : 'demo-output';
mkdirSync(outDir, { recursive: true });
const mp4 = join(outDir, `${name}.mp4`);
const ffmpeg = Bun.spawnSync(
  [
    'ffmpeg',
    '-y',
    '-i',
    `demo-output/${name}.webm`,
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-movflags',
    '+faststart',
    '-crf',
    process.env.DEMO_CRF ?? '20',
    mp4,
  ],
  { stdio: ['inherit', 'inherit', 'inherit'] },
);
if (ffmpeg.exitCode !== 0) {
  console.error(`ffmpeg failed (exit ${ffmpeg.exitCode}) converting demo-output/${name}.webm.`);
  process.exit(ffmpeg.exitCode ?? 1);
}
console.log(mp4);
