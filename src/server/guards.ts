/** Vite's dev server (5173) and the e2e server (5174) proxy /api and may forward their own Host. */
const PROXY_HOSTS = ['localhost:5173', 'localhost:5174', '127.0.0.1:5173', '127.0.0.1:5174'];

/** The one Host and Origin rule that REST, streams and sockets share. */
export interface Guards {
  hostAllowed(host: string | null): boolean;
  /** False for a missing Origin: whether that is acceptable is the caller's call (REST reads allow it, sockets with login don't). */
  originAllowed(origin: string | null): boolean;
}

export function createGuards(opts: { port: number; publicUrl?: string }): Guards {
  const hosts = new Set([`127.0.0.1:${opts.port}`, `localhost:${opts.port}`, ...PROXY_HOSTS]);
  const origins = new Set([...hosts].map((h) => `http://${h}`));
  if (opts.publicUrl) {
    const pub = new URL(opts.publicUrl);
    hosts.add(pub.host.toLowerCase());
    origins.add(pub.origin.toLowerCase());
  }
  return {
    hostAllowed: (host) => host !== null && hosts.has(host.toLowerCase()),
    originAllowed: (origin) => origin !== null && origins.has(origin.toLowerCase()),
  };
}
