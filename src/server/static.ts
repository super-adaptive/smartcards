import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.map': 'application/json',
};

async function fileBytes(path: string): Promise<Buffer | null> {
  try {
    if (!(await stat(path)).isFile()) return null;
    return await readFile(path);
  } catch {
    return null;
  }
}

const respond = (path: string, bytes: Buffer) =>
  new Response(new Uint8Array(bytes), {
    headers: { 'content-type': TYPES[extname(path)] ?? 'application/octet-stream' },
  });

/**
 * Serves the built client from `distDir`: a real file when the path names one, otherwise the SPA shell.
 * Returns null when there is no built client, a 400 for a malformed percent-escape.
 */
export async function serveClient(distDir: string, pathname: string): Promise<Response | null> {
  const indexPath = join(distDir, 'index.html');
  const index = await fileBytes(indexPath);
  if (!index) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return Response.json({ ok: false, error: 'malformed path' }, { status: 400 });
  }
  const requested = normalize(join(distDir, decoded));
  if (requested.startsWith(distDir + sep)) {
    const bytes = await fileBytes(requested);
    if (bytes) return respond(requested, bytes);
  }
  return respond(indexPath, index);
}
