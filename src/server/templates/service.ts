// Organisation board templates: saved from a board's setup by an organisation admin, used by anyone who may create a
// board. Built-ins are code and never change; every write lands in the organisation log.

import { isOrgAdmin } from '../../shared/accounts';
import { CommandError } from '../../shared/commands';
import { orgDraft } from '../../shared/org';
import { ROLE_DENIED } from '../../shared/permissions';
import { BUILT_IN_TEMPLATES, builtInTemplate } from '../../shared/templates/builtIn';
import {
  type BoardTemplate,
  BUILT_IN_PREFIX,
  setupFromBoard,
  TEMPLATE_MAX_BYTES,
  templateErrors,
} from '../../shared/templates/model';
import type { Actor, Id } from '../../shared/types';
import type { Authorize } from '../auth/authorize';
import type { Principal } from '../auth/oidc';
import type { AccountStorage } from '../storage/backend';
import type { BoardStore } from '../store';

const CLASH = 'already exists';

export class TemplateService {
  constructor(
    private readonly accounts: AccountStorage,
    private readonly store: BoardStore,
    private readonly authorize: Authorize,
    private readonly now: () => string,
  ) {}

  private tail: Promise<unknown> = Promise.resolve();

  /** Writes run one at a time, in order; a failed one does not hold up the next. */
  private serial<T>(work: () => Promise<T>): Promise<T> {
    const run = this.tail.then(work, work);
    this.tail = run.catch(() => undefined);
    return run;
  }

  /** Built-ins first, then the organisation's. */
  async list(): Promise<BoardTemplate[]> {
    return [...BUILT_IN_TEMPLATES, ...(await this.accounts.listTemplates())];
  }

  async get(id: Id): Promise<BoardTemplate> {
    const found = builtInTemplate(id) ?? (await this.accounts.getTemplate(id));
    if (!found) throw new CommandError('not_found', `template "${id}" not found`);
    return found;
  }

  save(
    p: Principal,
    input: { fromBoard: Id; name: string; description?: string },
    actor: Actor,
  ): Promise<BoardTemplate> {
    return this.serial(() => this.doSave(p, input, actor));
  }

  private async doSave(
    p: Principal,
    input: { fromBoard: Id; name: string; description?: string },
    actor: Actor,
  ): Promise<BoardTemplate> {
    this.demandAdmin(p);
    const setup = this.setupOf(p, input.fromBoard);
    const template: BoardTemplate = {
      id: `tpl-${this.store.newId()}`,
      name: input.name.trim(),
      description: input.description ?? '',
      boardType: 'main',
      version: 1,
      setup,
      updatedAt: this.now(),
      updatedBy: actor,
    };
    await this.put(template, await this.accounts.listTemplates(), actor);
    return template;
  }

  replace(p: Principal, id: Id, fromBoard: Id, actor: Actor): Promise<BoardTemplate> {
    return this.serial(() => this.doReplace(p, id, fromBoard, actor));
  }

  private async doReplace(p: Principal, id: Id, fromBoard: Id, actor: Actor): Promise<BoardTemplate> {
    this.demandAdmin(p);
    const before = await this.writable(id);
    const template: BoardTemplate = {
      ...before,
      version: before.version + 1,
      setup: this.setupOf(p, fromBoard),
      updatedAt: this.now(),
      updatedBy: actor,
    };
    await this.put(
      template,
      (await this.accounts.listTemplates()).filter((t) => t.id !== id),
      actor,
    );
    return template;
  }

  update(p: Principal, id: Id, patch: { name?: string; description?: string }, actor: Actor): Promise<BoardTemplate> {
    return this.serial(() => this.doUpdate(p, id, patch, actor));
  }

  private async doUpdate(
    p: Principal,
    id: Id,
    patch: { name?: string; description?: string },
    actor: Actor,
  ): Promise<BoardTemplate> {
    this.demandAdmin(p);
    const before = await this.writable(id);
    const template: BoardTemplate = {
      ...before,
      ...(patch.name !== undefined && { name: patch.name.trim() }),
      ...(patch.description !== undefined && { description: patch.description }),
      updatedAt: this.now(),
      updatedBy: actor,
    };
    await this.put(
      template,
      (await this.accounts.listTemplates()).filter((t) => t.id !== id),
      actor,
    );
    return template;
  }

  remove(p: Principal, id: Id, actor: Actor): Promise<void> {
    return this.serial(() => this.doRemove(p, id, actor));
  }

  private async doRemove(p: Principal, id: Id, actor: Actor): Promise<void> {
    this.demandAdmin(p);
    const before = await this.writable(id);
    await this.accounts.deleteTemplate(
      id,
      orgDraft({ at: this.now(), actor }, { type: 'template.remove', templateId: id, name: before.name }),
    );
  }

  private demandAdmin(p: Principal) {
    if (!isOrgAdmin(p.user)) throw new CommandError('forbidden', ROLE_DENIED);
  }

  /** The stored template; a built-in one is refused, an unknown one is 404. */
  private async writable(id: Id): Promise<BoardTemplate> {
    if (id.startsWith(BUILT_IN_PREFIX)) throw new CommandError('conflict', "built-in templates can't be changed");
    return this.get(id);
  }

  /** The setup of a main board the principal may read. */
  private setupOf(p: Principal, boardId: Id) {
    if (typeof boardId !== 'string') throw new CommandError('invalid', 'fromBoard must be a board id');
    const meta = this.store.boardMeta(boardId);
    if (!meta) throw new CommandError('not_found', `board "${boardId}" not found`);
    this.authorize.authorize(p, { canvasId: meta.canvasId, boardId }, 'read');
    const board = this.store.get(boardId);
    if ((board.type ?? 'main') !== 'main') {
      throw new CommandError('invalid', `only a main board can be saved as a template, not a "${board.type}" board`);
    }
    const setup = setupFromBoard(board);
    const size = JSON.stringify(setup).length;
    if (size > TEMPLATE_MAX_BYTES) {
      throw new CommandError(
        'invalid',
        `a template is at most ${TEMPLATE_MAX_BYTES / 1024} KB; this board's setup is ${Math.ceil(size / 1024)} KB`,
      );
    }
    return setup;
  }

  private async put(template: BoardTemplate, others: BoardTemplate[], actor: Actor) {
    const errors = templateErrors(template, [...BUILT_IN_TEMPLATES, ...others]);
    const clash = errors.find((e) => e.includes(CLASH));
    if (clash) throw new CommandError('conflict', clash);
    if (errors.length) throw new CommandError('invalid', errors.join('; '));
    await this.accounts.putTemplate(
      template,
      orgDraft(
        { at: template.updatedAt as string, actor },
        { type: 'template.set', templateId: template.id, name: template.name, version: template.version },
      ),
    );
  }
}
