/** Whether `bun run dev` seeds the Meridian organisation by itself: only an empty local store (`file:` or `sqlite:`). */
export function shouldAutoSeed(storageUrl: string, hasAccounts: boolean): boolean {
  return !hasAccounts && /^(file|sqlite):/.test(storageUrl);
}

/** The scheme of a storage URL, safe to print (the rest may hold a password). */
export const schemeOf = (storageUrl: string): string => storageUrl.split(':')[0] ?? '';
