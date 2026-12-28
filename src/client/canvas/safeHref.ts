import { isHttpUrl } from '../../shared/validate';

/** The URL when it is a plain http(s) link, else null: callers then render text, never an anchor. */
export function safeHref(value: unknown): string | null {
  return typeof value === 'string' && isHttpUrl(value) ? value : null;
}
