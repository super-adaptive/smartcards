// Import and export (T1 of the issue-trackers design): the connection, the tracker calls, and one batch per run through
// the store's apply as the tracker's agent, so every change lands in the change log.

import { CommandError } from '../../shared/commands';
import { isObject } from '../../shared/json';
import { orgDraft } from '../../shared/org';
import {
  type CardExternal,
  MAX_SECRET,
  MAX_SYNC_MARKS,
  MAX_TARGET,
  type PublicConnection,
  parseMapping,
  parseSync,
  providerForm,
  publicConnection,
  reversibleProblem,
  STATE_ROLES,
  type SyncHealth,
  sameState,
  type TrackerConnection,
  type TrackerMapping,
  type TrackerState,
} from '../../shared/trackers';
import type { Actor, Board, Card, Command, Id } from '../../shared/types';
import type { Authorize } from '../auth/authorize';
import type { Principal } from '../auth/oidc';
import { ensureOnRoster, loginWrite } from '../auth/roster';
import type { BoardStore } from '../store';
import {
  type IssueQuery,
  MAX_IMPORT,
  type TrackerAdapter,
  TrackerError,
  type TrackerIssue,
  type TrackerRegistry,
} from './api';
import { draftOf, exportedLink, issueMatches, markedCard, planImport, readMarker, usableMapping } from './plan';
import type { TrackerSync } from './sync';
import { type BoardTimes, baseOfCard, baseOfIssue, fieldsWritten, planTwoWayCard } from './twoWay';

export const MAX_EXPORT = 100;

export interface RunResult {
  created: number;
  updated: number;
  unchanged: number;
  skipped: { cardId?: Id; key?: string; reason: string }[];
  /** The change log entry the run wrote; null when nothing changed. */
  seq: number | null;
  /** Set when a tracker call failed part way: what was done before it is still recorded. */
  error?: string;
}

/** The agent a tracker's changes are made by, on request of the signed-in user (design D14). */
export const trackerAgent = (provider: string, onBehalfOf: Id): Actor => ({
  kind: 'agent',
  agentId: `tracker-${provider}`,
  initiative: 'request',
  onBehalfOf,
});

/** The agent a sync run writes as: nobody asked, the connection's saver is the principal (design, T2). */
export const syncAgent = (provider: string): Actor => ({
  kind: 'agent',
  agentId: `tracker-${provider}`,
  initiative: 'self',
});

/** One import or export per board at a time, across every service on a store, so two clicks can't both create. */
const running = new WeakMap<BoardStore, Map<Id, Promise<unknown>>>();

const isString = (v: unknown): v is string => typeof v === 'string';

export class TrackerService {
  private sync: TrackerSync | null = null;

  constructor(
    private readonly store: BoardStore,
    private readonly authorize: Authorize,
    private readonly adapters: TrackerRegistry,
  ) {}

  /** The runner that syncs this service's connections; told of every saved or removed connection. */
  attachSync(sync: TrackerSync) {
    this.sync = sync;
  }

  /** The board's sync health; anyone who reads the board. Null when sync is off. */
  health(principal: Principal, boardId: Id): SyncHealth | null {
    this.demand(principal, boardId, 'read');
    return this.sync?.health(boardId) ?? null;
  }

  /** Runs the board's sync now (Sync now); anyone who may edit the board. */
  async syncNow(principal: Principal, boardId: Id): Promise<SyncHealth> {
    this.demand(principal, boardId, 'write');
    const health = this.sync ? await this.sync.runNow(boardId) : null;
    if (!health) throw new CommandError('conflict', 'sync is off for this board');
    return health;
  }

  /** The providers this server can connect to. */
  providers(): { id: string; label: string }[] {
    return [...this.adapters.values()].map((a) => ({ id: a.provider, label: a.label }));
  }

  /** The board's connection without its secret; anyone who reads the board. */
  async connection(principal: Principal, boardId: Id): Promise<PublicConnection | null> {
    this.demand(principal, boardId, 'read');
    const c = await this.store.accounts.getTrackerConnection(boardId);
    return c ? publicConnection(c) : null;
  }

  /** Saves the board's connection; a board admin's. Without a secret the stored one is kept (same provider only). */
  async setConnection(principal: Principal, boardId: Id, input: unknown): Promise<PublicConnection> {
    this.demand(principal, boardId, 'manageBoard');
    if (!isObject(input)) throw new CommandError('invalid', 'the connection must be an object');
    const { mapping } = input;
    const sync = parseSync(input.sync);
    const { adapter, provider, target, given, secret } = await this.targetOf(boardId, input);
    const parsedMapping = parseMapping(mapping);
    if (parsedMapping.statuses.length) {
      parsedMapping.statuses = await this.checkStates(adapter, { target, secret }, parsedMapping.statuses);
    }
    if (sync?.direction === 'both') {
      const problem = reversibleProblem(this.store.get(boardId).statuses, parsedMapping);
      if (problem) throw new CommandError('invalid', problem);
    }
    const at = this.store.now();
    const user = principal.user;
    const connection: TrackerConnection = {
      boardId,
      provider,
      target,
      mapping: parsedMapping,
      ...(sync ? { sync } : {}),
      secret,
      updatedAt: at,
      updatedBy: user.id,
    };
    const actor: Actor = { kind: 'person', personId: user.id };
    await this.store.accounts.putTrackerConnection(
      connection,
      orgDraft(
        { at, actor },
        { type: 'tracker.set', boardId, provider, target: connection.target, secret: given ? 'set' : 'kept' },
      ),
    );
    await this.sync?.refresh(boardId);
    return publicConnection(connection);
  }

  /**
   * The states an issue of a target can be in (the Tracker tab's status choices); a board admin's, since it may use the
   * secret the request gives or, for the same provider and target, the stored one. Nothing is saved.
   */
  async states(principal: Principal, boardId: Id, input: unknown): Promise<TrackerState[]> {
    this.demand(principal, boardId, 'manageBoard');
    if (!isObject(input)) throw new CommandError('invalid', 'the request must be an object');
    const { adapter, target, secret } = await this.targetOf(boardId, input);
    return adapter.states({ target, secret });
  }

  /** A request's provider, target and secret, checked; without a secret the stored one, for the same target only. */
  private async targetOf(boardId: Id, input: Record<string, unknown>) {
    const { provider, target, secret } = input;
    if (!isString(provider)) throw new CommandError('invalid', 'provider must be a string');
    const adapter = this.adapter(provider);
    if (!isString(target) || target.length > MAX_TARGET) throw new CommandError('invalid', 'target must be a string');
    const problem = adapter.checkTarget(target.trim());
    if (problem) throw new CommandError('invalid', problem);
    if (secret !== undefined && secret !== null && (!isString(secret) || secret.length > MAX_SECRET)) {
      throw new CommandError('invalid', `secret must be a string of at most ${MAX_SECRET} characters`);
    }
    const before = await this.store.accounts.getTrackerConnection(boardId);
    const given = isString(secret) && secret.trim() !== '' ? secret.trim() : null;
    if (given === null && !before) {
      throw new CommandError('invalid', 'a new connection needs a secret (a token for the tracker)');
    }
    // The stored secret is kept only for the same provider and the same target (security review): a token given for one
    // repository is never pointed at another by whoever edits the connection later.
    if (given === null && before && (before.provider !== provider || before.target !== target.trim())) {
      throw new CommandError(
        'invalid',
        `a new ${providerForm(provider).target} needs its secret again (a token for the tracker)`,
      );
    }
    return { adapter, provider, target: target.trim(), given, secret: given ?? (before as TrackerConnection).secret };
  }

  /** Every status row names a state the provider lists for the target, written as the tracker spells it. */
  private async checkStates(
    adapter: TrackerAdapter,
    at: { target: string; secret: string },
    rows: TrackerMapping['statuses'],
  ): Promise<TrackerMapping['statuses']> {
    const listed = await adapter.states(at);
    return rows.map((r, i) => {
      const hit = listed.find((s) => sameState(s.name, r.state));
      if (!hit) {
        throw new CommandError(
          'invalid',
          `mapping.statuses[${i}].state "${r.state}" is not a state of ${at.target}: ${listed.map((s) => `"${s.name}"`).join(', ')}`,
        );
      }
      return { ...r, state: hit.name };
    });
  }

  /** Removes the board's connection; a board admin's. Cards keep their links. */
  async removeConnection(principal: Principal, boardId: Id): Promise<boolean> {
    this.demand(principal, boardId, 'manageBoard');
    const at = this.store.now();
    const removed = await this.store.accounts.deleteTrackerConnection(
      boardId,
      orgDraft({ at, actor: { kind: 'person', personId: principal.user.id } }, { type: 'tracker.remove', boardId }),
    );
    await this.sync?.refresh(boardId);
    return removed;
  }

  /** Issues to cards, as one batch: re-running it updates the cards it made and never duplicates (design, Import). */
  async import(principal: Principal, boardId: Id, request: unknown = {}): Promise<RunResult> {
    this.demand(principal, boardId, 'write');
    const { query, laneId } = parseImport(request);
    return this.exclusive(boardId, async () => {
      const connection = await this.connected(boardId);
      const adapter = this.adapter(connection.provider);
      if (laneId !== undefined && !this.store.hasLane(boardId, laneId)) {
        throw new CommandError('not_found', `lane "${laneId}" not found`);
      }
      const issues = await adapter.list(connection, query);
      await ensureOnRoster(this.store, boardId, principal.user);
      const now = this.store.now();
      const plan = planImport(this.store.get(boardId), connection.mapping, connection.provider, issues, {
        ...(laneId !== undefined ? { laneId } : {}),
        now,
        newId: this.store.newId,
      });
      const seq = await this.write(principal, boardId, connection.provider, plan.commands);
      return { created: plan.created, updated: plan.updated, unchanged: plan.unchanged, skipped: [], seq };
    });
  }

  /**
   * Cards to issues: a card without a link is created once, a linked one updated. The tracker calls come first, one card
   * at a time; then one batch records every link, also when a later call failed, so no card is ever created twice.
   */
  async export(principal: Principal, boardId: Id, request: unknown = {}): Promise<RunResult> {
    this.demand(principal, boardId, 'write');
    const selection = parseExport(request);
    return this.exclusive(boardId, async () => {
      const connection = await this.connected(boardId);
      this.adapter(connection.provider); // a provider this server no longer has is refused before anything runs
      const board = this.store.get(boardId);
      const result: RunResult = { created: 0, updated: 0, unchanged: 0, skipped: [], seq: null };
      let cardIds: Id[];
      if ('laneId' in selection) {
        if (!board.lanes.some((l) => l.id === selection.laneId)) {
          throw new CommandError('not_found', `lane "${selection.laneId}" not found`);
        }
        const inLane = board.cards.filter((c) => c.laneId === selection.laneId);
        if (inLane.length > MAX_EXPORT) {
          throw new CommandError(
            'invalid',
            `the lane has ${inLane.length} cards; export at most ${MAX_EXPORT} at once`,
          );
        }
        cardIds = inLane.sort((a, b) => a.y - b.y || a.x - b.x).map((c) => c.id);
      } else {
        cardIds = selection.cardIds;
      }
      const steps = await this.exportCards(connection, board, cardIds, result, { skipMissing: false });
      if (steps.length) {
        await ensureOnRoster(this.store, boardId, principal.user);
        result.seq = await this.write(principal, boardId, connection.provider, steps);
      }
      return result;
    });
  }

  /**
   * The tracker calls of an export, one card at a time, and the link steps that record them. An unlinked card first
   * looks for an issue carrying its marker (a create whose link was lost) and adopts it. A failure stops the run with
   * `result.error`; the steps made so far are still returned, so no card is ever created twice. With `skipMissing`, an
   * issue gone from the tracker is reported for its card and the run goes on; `onlyChanged` skips an issue that already
   * reads as the card (the listing is read for it).
   */
  private async exportCards(
    connection: TrackerConnection,
    board: Board,
    cardIds: Id[],
    result: RunResult,
    opts: { skipMissing: boolean; onlyChanged?: boolean },
  ): Promise<Command[]> {
    const adapter = this.adapter(connection.provider);
    const steps: Command[] = [];
    const now = this.store.now();
    const unlinked = cardIds.some((id) => {
      const card = board.cards.find((c) => c.id === id);
      return card && !card.external;
    });
    // One listing for the marker search and the comparison; issues beyond it are found by key on update.
    let listed: TrackerIssue[] = [];
    if (unlinked || opts.onlyChanged) {
      try {
        listed = await adapter.list(connection, { state: 'all', limit: MAX_IMPORT });
      } catch (e) {
        if (!(e instanceof TrackerError)) throw e;
        result.error = e.message;
        return steps;
      }
    }
    const linkedKeys = new Set(board.cards.flatMap((c) => (c.external ? [c.external.key] : [])));
    // A marker nobody can read is reported, never a reason to stop the run.
    for (const issue of listed) {
      if (!linkedKeys.has(issue.key) && readMarker(issue.body) === 'malformed') {
        result.skipped.push({ key: issue.key, reason: 'its card marker can not be read' });
      }
    }
    for (const cardId of cardIds) {
      const card = board.cards.find((c) => c.id === cardId);
      if (!card) {
        const clone = (board.clones ?? []).some((k) => k.id === cardId);
        if (!clone) throw new CommandError('not_found', `card "${cardId}" not found`);
        result.skipped.push({ cardId, reason: 'a clone: export the card on its own board' });
        continue;
      }
      const ext = card.external;
      const ours = ext?.provider === connection.provider && adapter.owns(connection.target, ext.key);
      if (ext && !ours) {
        result.skipped.push({ cardId, reason: `linked to ${ext.provider} ${ext.key}` });
        continue;
      }
      // Only a key a run recorded is updated: every run records a version (security review, defence in depth).
      if (ext && ext.importedVersion === null && ext.exportedVersion === null) {
        result.skipped.push({ cardId, reason: `linked to ${ext.key} without an import or export` });
        continue;
      }
      const draft = draftOf(board, connection.mapping, card);
      const adopted = ext
        ? undefined
        : listed.find((i) => !linkedKeys.has(i.key) && markedCard(i.body, board.id) === card.id);
      const key = ext?.key ?? adopted?.key;
      const current = key === undefined ? undefined : listed.find((i) => i.key === key);
      // Nothing moved since this board's last push: the issue is as that push left it and the card as it was pushed.
      // Compared by version and hashes, not by text, since a tracker may rewrite what it is sent (Linear rewrites
      // Markdown), which would otherwise read as a difference on every run.
      if (
        opts.onlyChanged &&
        ext?.base &&
        current &&
        current.version === ext.exportedVersion &&
        sameHashes(baseOfCard(board, connection.mapping, card), ext.base)
      ) {
        result.unchanged++;
        continue;
      }
      if (opts.onlyChanged && current && issueMatches(current, draft)) {
        if (adopted) {
          steps.push({
            type: 'card.setExternal',
            cardId,
            external: {
              ...exportedLink(card, adopted, connection.provider, now),
              base: baseOfCard(board, connection.mapping, card),
            },
          });
          linkedKeys.add(adopted.key);
          result.updated++;
        } else result.unchanged++;
        continue;
      }
      try {
        const issue =
          key !== undefined ? await adapter.update(connection, key, draft) : await adapter.create(connection, draft);
        steps.push({
          type: 'card.setExternal',
          cardId,
          // The card's values as pushed: what the next sync out compares the card with (above).
          external: {
            ...exportedLink(card, issue, connection.provider, now),
            base: baseOfCard(board, connection.mapping, card),
          },
        });
        linkedKeys.add(issue.key);
        if (key !== undefined) result.updated++;
        else result.created++;
      } catch (e) {
        if (!(e instanceof TrackerError)) throw e;
        if (opts.skipMissing && e.kind === 'not_found') {
          result.skipped.push({ cardId, reason: `${key} is not on the tracker any more` });
          continue;
        }
        result.error = `${card.title}: ${e.message}`;
        break;
      }
    }
    return steps;
  }

  /**
   * One sync run of a board (T2), by the runner: as the tracker's agent on its own initiative, for the account that
   * saved the connection, whose role is checked now and again in the queue turn. Direction \`in\` imports every issue the
   * mapping reads; \`out\` exports the linked cards and the unlinked ones in the mapped lane that differ from their issue.
   */
  async syncRun(boardId: Id): Promise<RunResult> {
    return this.exclusive(boardId, async () => {
      const connection = await this.connected(boardId);
      const direction = connection.sync?.direction;
      if (!direction) throw new CommandError('conflict', 'sync is off for this board');
      const meta = this.store.boardMeta(boardId);
      if (!meta) throw new CommandError('not_found', `board "${boardId}" not found`);
      const user = await this.store.accounts.getUser(connection.updatedBy);
      if (!user || !this.authorize.may(user, { canvasId: meta.canvasId, boardId }, 'write')) {
        throw new CommandError('forbidden', 'the account that saved the connection may no longer edit this board');
      }
      const adapter = this.adapter(connection.provider);
      const result: RunResult = { created: 0, updated: 0, unchanged: 0, skipped: [], seq: null };
      let steps: Command[];
      if (direction === 'in') {
        const issues = await adapter.list(connection, { state: 'all', limit: MAX_IMPORT });
        const plan = planImport(this.store.get(boardId), connection.mapping, connection.provider, issues, {
          now: this.store.now(),
          newId: this.store.newId,
        });
        Object.assign(result, { created: plan.created, updated: plan.updated, unchanged: plan.unchanged });
        steps = plan.commands;
      } else if (direction === 'both') {
        steps = await this.twoWay(connection, result);
      } else {
        const board = this.store.get(boardId);
        const laneId = usableMapping(board, connection.mapping).laneId ?? board.lanes[0]?.id;
        const cardIds = board.cards
          .filter((c) =>
            c.external
              ? c.external.provider === connection.provider && adapter.owns(connection.target, c.external.key)
              : c.laneId === laneId,
          )
          .sort((a, b) => a.y - b.y || a.x - b.x)
          .slice(0, MAX_EXPORT)
          .map((c) => c.id);
        steps = await this.exportCards(connection, board, cardIds, result, { skipMissing: true, onlyChanged: true });
      }
      if (steps.length) {
        await ensureOnRoster(this.store, boardId, user);
        const command: Command = steps.length === 1 ? steps[0]! : { type: 'batch', commands: steps };
        const applied = await this.store.apply(boardId, command, syncAgent(connection.provider), {
          ...loginWrite(this.authorize, user),
          trackerRun: true,
        });
        result.seq = applied.change.seq;
      }
      return result;
    });
  }

  /**
   * A two-way run (T3): new cards of the mapped lane become issues (adopting a marked one), linked cards and their issues
   * are settled field by field (`planTwoWayCard`), and issues no card shows become cards. The tracker calls come first;
   * the steps that record them follow in one batch. A card whose push failed gets no step at all, so its agreed hashes
   * never claim a value the tracker doesn't have.
   */
  private async twoWay(connection: TrackerConnection, result: RunResult): Promise<Command[]> {
    const adapter = this.adapter(connection.provider);
    const boardId = connection.boardId;
    const board = this.store.get(boardId);
    const now = this.store.now();
    const ours = (c: Card) =>
      c.external?.provider === connection.provider && adapter.owns(connection.target, c.external.key);
    const laneId = usableMapping(board, connection.mapping).laneId ?? board.lanes[0]?.id;

    // 1. New cards of the mapped lane: created on the tracker, or adopted by their marker.
    const fresh = board.cards
      .filter((c) => !c.external && c.laneId === laneId)
      .sort((a, b) => a.y - b.y || a.x - b.x)
      .slice(0, MAX_EXPORT)
      .map((c) => c.id);
    const steps: Command[] = fresh.length
      ? (await this.exportCards(connection, board, fresh, result, { skipMissing: true, onlyChanged: true })).map(
          (step) => {
            if (step.type !== 'card.setExternal' || !step.external) return step;
            const card = board.cards.find((c) => c.id === step.cardId) as Card;
            return { ...step, external: { ...step.external, base: baseOfCard(board, connection.mapping, card) } };
          },
        )
      : [];
    if (result.error) return steps;
    const taken = new Set(steps.flatMap((s) => (s.type === 'card.setExternal' && s.external ? [s.external.key] : [])));

    // 2. Linked cards against their issues.
    const issues = await adapter.list(connection, { state: 'all', limit: MAX_IMPORT });
    const byKey = new Map(issues.map((i) => [i.key, i]));
    let times: Map<string, string> | null = null;
    const boardTimes: BoardTimes = (cardId, field) => {
      if (!times) {
        times = new Map();
        for (const e of this.store.changes(boardId)) {
          if (e.actor.kind === 'agent' && e.actor.agentId === `tracker-${connection.provider}`) continue;
          for (const cid of new Set(e.cardIds)) {
            for (const f of fieldsWritten(e.command, cid)) times.set(`${cid}\n${f}`, e.at);
          }
        }
      }
      return times.get(`${cardId}\n${field}`) ?? null;
    };
    for (const card of board.cards) {
      if (!ours(card)) continue;
      const ext = card.external as CardExternal;
      taken.add(ext.key);
      const issue = byKey.get(ext.key);
      if (!issue) {
        result.skipped.push({ cardId: card.id, reason: `${ext.key} is not in the tracker's listing` });
        continue;
      }
      const plan = planTwoWayCard(board, connection.mapping, card, issue, boardTimes);
      for (const n of plan.notes) {
        if (n.kind === 'unmapped') result.skipped.push({ cardId: card.id, reason: n.detail });
      }
      if (!plan.changed) {
        result.unchanged++;
        continue;
      }
      let written = issue;
      if (plan.push) {
        try {
          written = await adapter.update(connection, ext.key, plan.push);
        } catch (e) {
          if (!(e instanceof TrackerError)) throw e;
          if (e.kind === 'not_found') {
            result.skipped.push({ cardId: card.id, reason: `${ext.key} is not on the tracker any more` });
            continue;
          }
          result.error = `${card.title}: ${e.message}`;
          break;
        }
      }
      steps.push(...plan.steps, {
        type: 'card.setExternal',
        cardId: card.id,
        external: {
          ...ext,
          url: issue.url,
          importedVersion: issue.version,
          exportedVersion: plan.push ? written.version : ext.exportedVersion,
          syncedAt: now,
          base: plan.base,
        },
      });
      let marks = card.syncMarks ?? [];
      for (const note of plan.notes) {
        marks = [
          ...marks.filter((x) => !(x.kind === note.kind && x.field === note.field)),
          { kind: note.kind, field: note.field, at: now },
        ].slice(-MAX_SYNC_MARKS);
        steps.push({ type: 'card.syncMarks', cardId: card.id, marks, note });
      }
      if (plan.steps.length || plan.push) result.updated++;
      else result.unchanged++;
    }
    if (result.error) return steps;

    // 3. Issues no card shows become cards, agreeing on what they read as.
    const unseen = issues.filter((i) => !taken.has(i.key));
    if (unseen.length) {
      const plan = planImport(board, connection.mapping, connection.provider, unseen, { now, newId: this.store.newId });
      for (const step of plan.commands) {
        if (step.type === 'card.setExternal' && step.external) {
          const issue = byKey.get(step.external.key) as TrackerIssue;
          steps.push({ ...step, external: { ...step.external, base: baseOfIssue(board, connection.mapping, issue) } });
        } else steps.push(step);
      }
      result.created += plan.created;
    }
    return steps;
  }

  private demand(principal: Principal, boardId: Id, action: 'read' | 'write' | 'manageBoard') {
    const meta = this.store.boardMeta(boardId);
    if (!meta) throw new CommandError('not_found', `board "${boardId}" not found`);
    this.authorize.authorize(principal, { canvasId: meta.canvasId, boardId }, action);
  }

  private adapter(provider: string): TrackerAdapter {
    const adapter = this.adapters.get(provider);
    if (!adapter) throw new CommandError('invalid', `no tracker "${provider}" on this server`);
    return adapter;
  }

  private async connected(boardId: Id): Promise<TrackerConnection> {
    const c = await this.store.accounts.getTrackerConnection(boardId);
    if (!c) throw new CommandError('conflict', 'this board has no tracker connection');
    return c;
  }

  /** One batch as the tracker's agent, checked against the user's role again in the queue turn. */
  private async write(
    principal: Principal,
    boardId: Id,
    provider: string,
    commands: Command[],
  ): Promise<number | null> {
    if (!commands.length) return null;
    const command: Command = commands.length === 1 ? commands[0]! : { type: 'batch', commands };
    const applied = await this.store.apply(boardId, command, trackerAgent(provider, principal.user.id), {
      ...loginWrite(this.authorize, principal.user),
      trackerRun: true,
    });
    return applied.change.seq;
  }

  private exclusive<T>(boardId: Id, run: () => Promise<T>): Promise<T> {
    const queues = running.get(this.store) ?? new Map<Id, Promise<unknown>>();
    running.set(this.store, queues);
    const result = (queues.get(boardId) ?? Promise.resolve()).then(run);
    queues.set(
      boardId,
      result.catch(() => {}),
    );
    return result;
  }
}

function parseImport(request: unknown): { query: IssueQuery; laneId?: Id } {
  if (!isObject(request)) throw new CommandError('invalid', 'the import must be an object');
  const q = request.query ?? {};
  if (!isObject(q)) throw new CommandError('invalid', 'query must be an object');
  const query: IssueQuery = {};
  if (q.state !== undefined) {
    if (!([...STATE_ROLES, 'all'] as unknown[]).includes(q.state)) {
      throw new CommandError('invalid', 'query.state must be "open", "closed" or "all"');
    }
    query.state = q.state as IssueQuery['state'];
  }
  if (q.labels !== undefined) {
    if (!Array.isArray(q.labels) || q.labels.length > 20 || !q.labels.every((l) => isString(l) && l.trim() !== '')) {
      throw new CommandError('invalid', 'query.labels must be a list of at most 20 labels');
    }
    query.labels = q.labels.map((l) => (l as string).trim());
  }
  if (q.limit !== undefined) {
    if (!Number.isInteger(q.limit) || (q.limit as number) < 1 || (q.limit as number) > MAX_IMPORT) {
      throw new CommandError('invalid', `query.limit must be a whole number from 1 to ${MAX_IMPORT}`);
    }
    query.limit = q.limit as number;
  }
  const { laneId } = request;
  if (laneId !== undefined && laneId !== null && !isString(laneId)) {
    throw new CommandError('invalid', 'laneId must be a string');
  }
  return { query, ...(isString(laneId) ? { laneId } : {}) };
}

function parseExport(request: unknown): { cardIds: Id[] } | { laneId: Id } {
  if (!isObject(request)) throw new CommandError('invalid', 'the export must be an object');
  const { cardIds, laneId } = request;
  if ((cardIds === undefined) === (laneId === undefined)) {
    throw new CommandError('invalid', 'give either cardIds or laneId');
  }
  if (laneId !== undefined) {
    if (!isString(laneId)) throw new CommandError('invalid', 'laneId must be a string');
    return { laneId };
  }
  if (
    !Array.isArray(cardIds) ||
    cardIds.length < 1 ||
    cardIds.length > MAX_EXPORT ||
    !cardIds.every((id) => isString(id))
  ) {
    throw new CommandError('invalid', `cardIds must list 1 to ${MAX_EXPORT} card ids`);
  }
  return { cardIds: [...new Set(cardIds as Id[])] };
}

/** Whether two sets of field hashes are the same, field by field. */
function sameHashes(a: Partial<Record<string, string>>, b: Partial<Record<string, string>>): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].every((k) => a[k] === b[k]);
}
