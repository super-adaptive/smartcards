// Board template tools of the MCP server, and a generic create_board. Templates are the organisation's (saved by an
// organisation admin, used by anyone who may create a board); the service asks the guard, so these answer as REST does.

import { CommandError } from '../../shared/commands';
import { slugOf } from '../../shared/ids';
import type { BoardTemplate } from '../../shared/templates/model';
import { templateOutline } from '../../shared/templates/model';
import type { Id } from '../../shared/types';
import type { Principal } from '../auth/oidc';
import type { CreationTarget } from '../canvasStore';
import type { ToolContext } from '../mcp';
import { type Args, actorOf, optString, reqString, ToolError } from './args';
import { canvasArg } from './canvasTools';

type Schema = (properties: Record<string, unknown>, required: string[]) => unknown;

export const TEMPLATE_INSTRUCTIONS = `A template is an organisation-wide starting setup for a board (lanes, statuses, card types and so on).
list_templates and get_template read them; save_template (from an existing main board) and remove_template are an
organisation admin's. create_board makes a blank main board, or one from a template, on a canvas; its id defaults to the
title's slug (with -2, -3 on a clash) and you become a board admin of it. Use create_story_map and create_brainstorm for
those board types.`;

/** The template tools as [name, description, schema]. */
export function templateTools(h: { read: Schema; write: Schema; canvasProp: unknown }) {
  const { read, write, canvasProp } = h;
  const template = { type: 'string', description: 'Template id (see list_templates)' };
  return [
    [
      'list_templates',
      "List the board templates (built-in ones and the organisation's) with their lanes and card types.",
      read({}, []),
    ],
    ['get_template', 'Read one board template in full.', read({ template }, ['template'])],
    [
      'save_template',
      "Save a main board's setup as a new organisation template, by an organisation admin. Answers the template id and version.",
      write(
        {
          board: { type: 'string', description: 'Board id to take the setup from (see list_boards)' },
          name: { type: 'string' },
          description: { type: 'string' },
        },
        ['board', 'name'],
      ),
    ],
    [
      'remove_template',
      'Remove an organisation template, by an organisation admin. Built-in ones cannot be removed.',
      write({ template }, ['template']),
    ],
    [
      'create_board',
      'Make a board on a canvas: blank, or from a template. Needs the right to create a board on the canvas. Answers its board id, title and url.',
      write(
        {
          title: { type: 'string' },
          canvas: canvasProp,
          template,
          id: { type: 'string', description: 'Board id; default: the title as a slug, with -2, -3 on a clash' },
        },
        ['title'],
      ),
    ],
  ];
}

/** The templates tools that only read. */
export const TEMPLATE_READ_TOOLS = ['list_templates', 'get_template'];

export const TEMPLATE_TOOL_NAMES = new Set([
  'list_templates',
  'get_template',
  'save_template',
  'remove_template',
  'create_board',
]);

const summary = (t: BoardTemplate) => ({
  id: t.id,
  name: t.name,
  description: t.description,
  version: t.version,
  built_in: t.builtIn === true,
  ...templateOutline(t),
});

/** The first of `<slug>`, `<slug>-2`, … that is not a board yet. */
function freeBoardId(ctx: ToolContext, title: string): Id {
  const slug = slugOf(title, 'board');
  for (let n = 1; ; n++) {
    const id = n === 1 ? slug : `${slug}-${n}`;
    if (!ctx.store.boardMeta(id)) return id;
  }
}

async function createBoard(
  ctx: ToolContext,
  a: Args,
  principal: Principal,
  templates: NonNullable<ToolContext['opts']['templates']>,
) {
  const canvasId = canvasArg(ctx, a, principal);
  const title = reqString(a, 'title');
  const actor = actorOf(a, principal);
  const check = (_target: CreationTarget) => ctx.authorize.authorize(principal, { canvasId }, 'createBoard');
  // As REST asks: the role first, then the template, so a refused caller learns nothing of which templates exist.
  check(ctx.store.canvases.creationTarget(canvasId, {}));
  const templateId = optString(a, 'template');
  const template = templateId !== undefined ? await templates.get(templateId) : undefined;
  const explicit = optString(a, 'id');
  for (let tries = 0; ; tries++) {
    const id = explicit ?? freeBoardId(ctx, title);
    try {
      const made = await ctx.store.canvases.createBoard(canvasId, id, title, actor, {
        principal: principal.user.id,
        check,
        ...(template && { template }),
      });
      return { board: made.id, title: made.title, url: ctx.urlFor(made.id) };
    } catch (e) {
      // A board made between the check and the write: the next free id.
      if (explicit === undefined && e instanceof CommandError && /already exists/.test(e.message) && tries < 10)
        continue;
      throw e;
    }
  }
}

export async function templateTool(ctx: ToolContext, name: string, a: Args, principal: Principal) {
  const templates = ctx.opts.templates;
  if (!templates) throw new ToolError('board templates are not set up on this server');
  switch (name) {
    case 'list_templates':
      return (await templates.list()).map(summary);
    case 'get_template':
      return await templates.get(reqString(a, 'template'));
    case 'save_template': {
      const description = optString(a, 'description');
      const saved = await templates.save(
        principal,
        {
          fromBoard: reqString(a, 'board'),
          name: reqString(a, 'name'),
          ...(description !== undefined && { description }),
        },
        actorOf(a, principal),
      );
      return { template: saved.id, version: saved.version };
    }
    case 'remove_template': {
      const id = reqString(a, 'template');
      await templates.remove(principal, id, actorOf(a, principal));
      return { removed: id };
    }
    case 'create_board':
      return createBoard(ctx, a, principal, templates);
    default:
      throw new ToolError(`unknown tool ${name}`);
  }
}
