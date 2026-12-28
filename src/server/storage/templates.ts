import type { BoardTemplate } from '../../shared/templates/model';

/** An organisation template never claims to be built in: storage drops the flag on the way in and out. */
export function stripBuiltIn(template: BoardTemplate): BoardTemplate {
  const { builtIn: _builtIn, ...rest } = template;
  return rest;
}

/** By name ignoring case, ties by id; the order every backend lists and exports in. */
export function sortTemplates(templates: BoardTemplate[]): BoardTemplate[] {
  return [...templates].sort((a, b) => {
    const byName = a.name.localeCompare(b.name, 'en', { sensitivity: 'base' });
    return byName !== 0 ? byName : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}
