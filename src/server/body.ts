import { CommandError } from '../shared/commands';

/** The JSON body as an object, or a CommandError that maps to 400. */
export async function body(c: { req: { json(): Promise<unknown> } }): Promise<Record<string, unknown>> {
  let parsed: unknown;
  try {
    parsed = await c.req.json();
  } catch {
    throw new CommandError('invalid', 'request body is not valid JSON');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new CommandError('invalid', 'request body must be a JSON object');
  }
  return parsed as Record<string, unknown>;
}
