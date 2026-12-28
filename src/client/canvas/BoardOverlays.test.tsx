// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentProps, ReactNode } from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { Clone } from '../../shared/clones';
import { asPerson, cardFixture, makeBoard } from '../../shared/testing';
import type { Board } from '../../shared/types';
import { PresenceStore } from '../live/PresenceStore';
import type { LiveHandle } from '../live/useLive';
import { BoardOverlays } from './BoardOverlays';
import { CanvasToolsContext, ClonedOnContext } from './boardContexts';
import { RolesContext } from './roles';
import { ScopeRegistry, ScopeRegistryContext } from './scopes';
import { testScope } from './scopeTesting';

const seen = vi.hoisted(() => ({ rooms: [] as string[] }));
// Stands in for the lazy editor chunk: it records the room it types in.
vi.mock('./SharedField', () => ({
  default: function MockField({ boardId, fallback }: { boardId: string; fallback: ReactNode }) {
    seen.rooms.push(boardId);
    return <>{fallback}</>;
  },
}));

afterEach(() => {
  cleanup();
  seen.rooms.length = 0;
});

const clone: Clone = {
  id: 'k1',
  of: { boardId: 'a', cardId: 'c1' },
  laneId: 'lane-b',
  zoneId: null,
  x: 0,
  y: 0,
  createdBy: { by: asPerson, at: '2026-11-09T10:00:00.000Z' },
};
const ownerBoard = (): Board => ({
  ...makeBoard(),
  id: 'a',
  title: 'Owner',
  statuses: [
    { id: 'ready', name: 'Ready', key: 'r', color: '#0a0', badge: 'R', role: 'open' },
    { id: 'shipped', name: 'Shipped', key: 's', color: '#00a', badge: 'S', role: 'done' },
  ],
  cards: [cardFixture({ id: 'c1', title: 'Order trays', statusId: 'ready' })],
});
const hostBoard = (): Board => ({ ...makeBoard(), id: 'b', title: 'Host', clones: [clone] });

function setup(
  props: Partial<ComponentProps<typeof BoardOverlays>> = {},
  clonedOn?: ClonedOnMap,
  liveOf?: (id: string) => LiveHandle | null,
  roles: ComponentProps<typeof RolesContext.Provider>['value'] = null,
) {
  const registry = new ScopeRegistry();
  const owner = ownerBoard();
  registry.set('a', testScope(owner));
  const hostRun = vi.fn();
  const ownerRun = vi.fn();
  const setNotice = vi.fn();
  const host = hostBoard();
  const writesOf = (id: string) =>
    id === 'a'
      ? ({ run: ownerRun, boardRef: { current: owner } } as never)
      : id === 'b'
        ? ({ run: hostRun, boardRef: { current: host } } as never)
        : null;
  const result = render(
    <RolesContext.Provider value={roles}>
      <ScopeRegistryContext.Provider value={registry}>
        <CanvasToolsContext.Provider value={{ addArea: null, writesOf, liveOf }}>
          <ClonedOnContext.Provider value={clonedOn ?? new Map()}>
            <BoardOverlays
              board={host}
              live={null}
              me={asPerson}
              myName="Dylan"
              writes={{ run: hostRun, exec: vi.fn(), setNotice }}
              checkIn={
                {
                  active: false,
                  pos: null,
                  ending: false,
                  prev: vi.fn(),
                  next: vi.fn(),
                  leave: vi.fn(),
                  end: vi.fn(),
                  summary: null,
                  closeSummary: vi.fn(),
                } as never
              }
              banner={null}
              settingsOpen={false}
              setSettingsOpen={vi.fn()}
              settingsButton={{ current: null }}
              picker={null}
              setPicker={vi.fn()}
              modalCard={undefined}
              setModalId={vi.fn()}
              deletedNotice={null}
              popup={null}
              setPopup={vi.fn()}
              {...props}
            />
          </ClonedOnContext.Provider>
        </CanvasToolsContext.Provider>
      </ScopeRegistryContext.Provider>
    </RolesContext.Provider>,
  );
  return { ...result, hostRun, ownerRun, setNotice, owner, host };
}
type ClonedOnMap = ComponentProps<typeof ClonedOnContext.Provider>['value'];

describe('clones', () => {
  test("the status pop-up on a clone offers the owner's statuses and sets the owner's card", async () => {
    const t = setup({ popup: { cardId: 'k1', at: { x: 1, y: 2 } } });
    const popup = screen.getByTestId('status-popup');
    expect(within(popup).getByRole('button', { name: /Shipped/ })).toBeTruthy();
    expect(within(popup).queryByRole('button', { name: /Blocked/ })).toBeNull();
    await userEvent.keyboard('s');
    expect(t.ownerRun).toHaveBeenCalledWith(
      { type: 'card.setStatus', cardId: 'c1', statusId: 'shipped' },
      expect.any(Function),
    );
    expect(t.hostRun).not.toHaveBeenCalled();
  });

  test('the modal opened from a clone is the owning card with the clone header and Remove, and no Delete', async () => {
    const setModalId = vi.fn();
    const t = setup({ modalClone: clone, setModalId });
    expect(screen.getByRole('dialog').getAttribute('aria-label')).toBe('Card: Order trays');
    expect(screen.getByTestId('card-clone-header').textContent).toContain('the card lives on Owner');
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
    await userEvent.click(screen.getByTestId('card-clone-remove'));
    expect(t.hostRun).toHaveBeenCalledWith({ type: 'clone.remove', cloneId: 'k1' }, expect.any(Function));
    expect(t.ownerRun).not.toHaveBeenCalled();
  });

  test("a card's modal lists where else it is, with Remove for hosts the viewer may write", async () => {
    const owner = ownerBoard();
    const clonedOn = new Map([['a', new Map([['c1', [{ boardId: 'b', cloneId: 'k1' }]]])]]);
    const t = setup({ board: owner, modalCard: owner.cards[0] }, clonedOn);
    const row = within(screen.getByTestId('card-clones')).getByTestId('card-clone-b/k1');
    expect(row.textContent).toContain('Host');
    expect(row.textContent).toContain('Lane B');
    await userEvent.click(within(row).getByRole('button', { name: /Remove/ }));
    expect(t.hostRun).toHaveBeenCalledWith({ type: 'clone.remove', cloneId: 'k1' }, expect.any(Function));
  });

  test("a clone's modal is read-only when the viewer may not write the owner (R2)", () => {
    const roles = {
      roles: new Map([
        ['a', 'viewer'],
        ['b', 'editor'],
      ]),
      groups: new Map(),
      orgAdmin: false,
    } as never;
    setup({ modalClone: clone }, undefined, undefined, roles);
    expect((screen.getByLabelText('Title') as HTMLTextAreaElement).readOnly).toBe(true);
    cleanup();
    const writer = {
      roles: new Map([
        ['a', 'editor'],
        ['b', 'viewer'],
      ]),
      groups: new Map(),
      orgAdmin: false,
    } as never;
    setup({ modalClone: clone }, undefined, undefined, writer);
    expect((screen.getByLabelText('Title') as HTMLTextAreaElement).readOnly).toBe(false);
  });

  test("a clone's modal shows who is in the card in the owner's room, not the host's (R3b)", () => {
    const connection = { state: 'closed', send: vi.fn(), on: () => () => {} } as never;
    const owners = new PresenceStore(null);
    owners.apply([{ key: 'p:ana', name: 'Ana', kind: 'person', cardIds: ['c1'] }]);
    const hosts = new PresenceStore(null);
    hosts.apply([{ key: 'p:sam', name: 'Sam', kind: 'person', cardIds: ['c1'] }]);
    const room = (boardId: string, presence: PresenceStore) =>
      ({ boardId, connection, presence }) as unknown as LiveHandle;
    setup({ modalClone: clone, live: room('b', hosts) }, undefined, (id) => (id === 'a' ? room('a', owners) : null));
    const shown = screen.getByTestId('modal-presence');
    expect(shown.textContent).toContain('A');
    expect(shown.textContent).not.toContain('S');
  });

  test("a clone's modal types in the owner's room, not solo and not in the host's", async () => {
    const send = vi.fn();
    const connection = { state: 'open', send, on: () => () => {} } as never;
    const room = (boardId: string) => ({ boardId, connection, presence: null }) as unknown as LiveHandle;
    setup({ modalClone: clone, live: room('b') }, undefined, (id) => (id === 'a' ? room('a') : null));
    await waitFor(() => expect(seen.rooms.length).toBeGreaterThan(0));
    expect(new Set(seen.rooms)).toEqual(new Set(['a']));
    expect(screen.queryByText('Live editing unavailable')).toBeNull();
    // The owner's room sees the viewer open the card.
    expect(send).toHaveBeenCalledWith({ t: 'text.join', b: 'a', cardId: 'c1' });
    expect(send).not.toHaveBeenCalledWith(expect.objectContaining({ b: 'b' }));
  });
});
