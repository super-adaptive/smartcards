/**
 * The app was called Super Adaptive before: its variables are refused rather than ignored, since a server that ignored
 * the old storage variable would open an empty store. Kubernetes sets `_SERVICE_*` and `_PORT*` itself beside a Service
 * with the old name, so those are let through.
 */
function refuseOldVariables(env: Record<string, string | undefined>): void {
  const old = Object.keys(env).filter((name) => /^SUPER_ADAPTIVE_(?!SERVICE_|PORT(_|$))/.test(name) && env[name]);
  if (old.length === 0) return;
  const renames = old.sort().map((name) => `${name} is now ${name.replace('SUPER_ADAPTIVE_', 'SMARTCARDS_')}`);
  throw new Error(`the environment variables were renamed: ${renames.join(', ')}`);
}

/** Picks the storage URL: `--storage`, then `SMARTCARDS_STORAGE`, then `--data` as `file:<data>`, then `file:./data`. */
export function storageUrl(args: { storage?: string; data?: string; env: Record<string, string | undefined> }): string {
  refuseOldVariables(args.env);
  return args.storage || args.env.SMARTCARDS_STORAGE || `file:${args.data ?? './data'}`;
}
