import { ACT_AND_RESPOND } from './actAndRespond';
import type { BoardTemplate } from './model';

export const BUILT_IN_TEMPLATES: readonly BoardTemplate[] = [ACT_AND_RESPOND];

export function builtInTemplate(id: string): BoardTemplate | undefined {
  return BUILT_IN_TEMPLATES.find((t) => t.id === id);
}
