// @vitest-environment jsdom
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { cleanup, render, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { ySyncAnnotation } from 'y-codemirror.next';
import * as Y from 'yjs';
import { MAX_DESCRIPTION, MAX_TITLE, type ServerMessage, TextFrame, type TextFrameData } from '../../shared/live';
import { openCardText } from '../live/cardText';
import type { LiveConnection } from '../live/connection';
import SharedField, { fieldExtensions, keepPosition } from './SharedField';

afterEach(cleanup);

// jsdom has no layout; CodeMirror only needs these to exist.
Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
Range.prototype.getBoundingClientRect = () => new DOMRect();

function state(field: 'title' | 'description', doc: string, onRefuse = vi.fn()) {
  return { state: EditorState.create({ doc, extensions: fieldExtensions(field, onRefuse) }), onRefuse };
}

test('the title takes pasted newlines as spaces, one for each', () => {
  const { state: s } = state('title', 'ab');
  const next = s.update({
    changes: { from: 2, insert: 'c\nd\r\ne' },
    selection: { anchor: 8 },
    userEvent: 'input.paste',
  }).state;
  expect(next.doc.toString()).toBe('abc d e');
  expect(next.doc.lines).toBe(1);
  expect(next.selection.main.head).toBe(next.doc.length);
});

test('a description keeps newlines and drops carriage returns, so positions match the shared text', () => {
  const { state: s } = state('description', '');
  const next = s.update({ changes: { from: 0, insert: 'a\r\nb\rc\nd' } }).state;
  expect(next.doc.toString()).toBe('a\nb\nc\nd');
});

test('a carriage return from the server stays one character', () => {
  const { state: s } = state('description', 'a\r\nb');
  expect(s.doc.length).toBe(4);
});

test('an insert past the limit is refused with the reason; the text stays', () => {
  const title = state('title', 'x'.repeat(MAX_TITLE));
  const refused = title.state.update({ changes: { from: 0, insert: 'y' } });
  expect(refused.docChanged).toBe(false);
  expect(title.onRefuse).toHaveBeenCalledWith('A title can have at most 500 characters');

  const description = state('description', 'keep');
  const huge = description.state.update({ changes: { from: 0, insert: 'y'.repeat(MAX_DESCRIPTION) } });
  expect(huge.state.doc.toString()).toBe('keep');
  expect(description.onRefuse).toHaveBeenCalledWith('A description can have at most 100,000 characters');
});

test('the limit counts characters, as the server does, not UTF-16 units', () => {
  const { state: s, onRefuse } = state('title', '😀'.repeat(MAX_TITLE - 1));
  const next = s.update({ changes: { from: 0, insert: '😀' } });
  expect(next.docChanged).toBe(true);
  expect(onRefuse).not.toHaveBeenCalled();
});

test('text already over the limit can still be cut, and text from the server is never refused', () => {
  const { state: s, onRefuse } = state('title', 'x'.repeat(MAX_TITLE + 10));
  expect(s.update({ changes: { from: 0, to: 1 } }).docChanged).toBe(true);
  expect(s.update({ changes: { from: 0, insert: 'y' }, annotations: ySyncAnnotation.of({} as never) }).docChanged).toBe(
    true,
  );
  expect(onRefuse).not.toHaveBeenCalled();
});

function fakeConnection() {
  const messages = new Set<(m: ServerMessage) => void>();
  const frames = new Set<(f: TextFrameData) => void>();
  const states = new Set<(s: string) => void>();
  const sent: number[] = [];
  const connection = {
    state: 'open',
    send: () => true,
    sendFrame: (b: Uint8Array) => {
      sent.push(b[0] as number);
      return true;
    },
    on: (event: string, fn: never) => {
      const set = (event === 'message' ? messages : event === 'frame' ? frames : states) as Set<unknown>;
      set.add(fn);
      return () => set.delete(fn);
    },
  } as unknown as LiveConnection;
  const join = (text: string) => {
    const s = new Y.Doc();
    s.getText('text').insert(0, text);
    const saved = { title: text, description: text };
    for (const fn of messages)
      fn({ t: 'text.joined', b: 'b1', cardId: 'c1', epochs: { title: 'a', description: 'b' }, saved });
    for (const fn of frames)
      fn({
        kind: TextFrame.SyncUpdate,
        field: 'description',
        boardId: 'b1',
        cardId: 'c1',
        payload: Y.encodeStateAsUpdate(s),
      });
  };
  const error = (message: string) => {
    for (const fn of messages) fn({ t: 'text.error', b: 'b1', cardId: 'c1', field: 'description', message });
  };
  const vector = () => {
    for (const fn of frames)
      fn({
        kind: TextFrame.SyncVector,
        field: 'description',
        boardId: 'b1',
        cardId: 'c1',
        payload: Y.encodeStateVector(new Y.Doc()),
      });
  };
  const joinField = (field: 'title' | 'description', text: string, epoch = 'b') => {
    const s = new Y.Doc();
    s.getText('text').insert(0, text);
    const saved = { title: text, description: text };
    for (const fn of messages)
      fn({ t: 'text.joined', b: 'b1', cardId: 'c1', epochs: { title: epoch, description: epoch }, saved });
    for (const fn of frames)
      fn({ kind: TextFrame.SyncUpdate, field, boardId: 'b1', cardId: 'c1', payload: Y.encodeStateAsUpdate(s) });
  };
  let epochs = 0;
  const newEpoch = (text: string) => joinField('description', text, `e${++epochs}`);
  const drop = () => {
    (connection as { state: string }).state = 'connecting';
    for (const fn of states) fn('connecting');
  };
  return { connection, join, joinField, newEpoch, drop, error, vector, sent, listening: () => messages.size > 0 };
}

const props = (connection: LiveConnection) => ({
  boardId: 'b1',
  cardId: 'c1',
  field: 'description' as const,
  connection,
  me: { name: 'Dylan', color: '#2b6cb0' },
  label: 'Description',
  saved: 'Hello',
  fallback: <textarea aria-label="Description" readOnly />,
  onUnavailable: () => {},
  onReady: () => {},
});

test('readOnly applies: the content can be read and focused, not edited, and text still arrives', async () => {
  const { connection, join } = fakeConnection();
  const { container } = render(<SharedField {...props(connection)} readOnly />);
  join('Hello');
  const content = await waitFor(() => {
    const el = container.querySelector<HTMLElement>('.cm-content');
    if (!el) throw new Error('not mounted');
    return el;
  });
  expect(content.getAttribute('contenteditable')).toBe('false');
  expect(content.getAttribute('tabindex')).toBe('0');
  expect(content.getAttribute('aria-readonly')).toBe('true');
  expect(content.getAttribute('aria-label')).toBe('Description');
  expect(content.textContent).toBe('Hello');
});

test('an editor shows the fallback until the text arrives, then an editable field', async () => {
  const { connection, join } = fakeConnection();
  const { container } = render(<SharedField {...props(connection)} />);
  expect(container.querySelector('textarea')).not.toBeNull();
  expect(container.querySelector('.cm-content')).toBeNull();
  join('Hello');
  await waitFor(() => expect(container.querySelector('.cm-content')?.getAttribute('contenteditable')).toBe('true'));
  expect(container.querySelector('textarea')).toBeNull();
});

test('a problem the session already had when I joined stays until the board moves on', async () => {
  const f = fakeConnection();
  const close = openCardText(f.connection, 'b1', 'c1');
  f.join('Hello');
  f.error('Not saved yet: retrying');
  const { container, rerender } = render(<SharedField {...props(f.connection)} />);
  await waitFor(() => expect(container.querySelector('.cm-content')).not.toBeNull());
  expect(container.querySelector('[role="alert"]')?.textContent).toBe('Not saved yet: retrying');
  rerender(<SharedField {...props(f.connection)} saved="Hello, saved" />);
  await waitFor(() => expect(container.querySelector('[role="alert"]')).toBeNull());
  close();
});

test('tells when it is ready, once', async () => {
  const f = fakeConnection();
  const onReady = vi.fn();
  const { container } = render(<SharedField {...props(f.connection)} onReady={onReady} />);
  expect(onReady).not.toHaveBeenCalled();
  f.join('Hello');
  await waitFor(() => expect(container.querySelector('.cm-content')).not.toBeNull());
  expect(onReady).toHaveBeenCalledTimes(1);
});

test('a refused join gives up on live editing; an error once it is live does not', async () => {
  const f = fakeConnection();
  const onUnavailable = vi.fn();
  const { container } = render(<SharedField {...props(f.connection)} onUnavailable={onUnavailable} />);
  await waitFor(() => expect(f.listening()).toBe(true));
  f.error('Too many cards open for live editing');
  expect(onUnavailable).toHaveBeenCalledTimes(1);
  cleanup();

  const live = fakeConnection();
  const notCalled = vi.fn();
  const again = render(<SharedField {...props(live.connection)} onUnavailable={notCalled} />);
  await waitFor(() => expect(live.listening()).toBe(true));
  live.join('Hello');
  await waitFor(() => expect(again.container.querySelector('.cm-content')).not.toBeNull());
  live.error('A description can have at most 100,000 characters');
  expect(notCalled).not.toHaveBeenCalled();
  expect(container.querySelector('.cm-content')).toBeNull();
});

test("StrictMode's second mount answers the held vector only once", async () => {
  const f = fakeConnection();
  const close = openCardText(f.connection, 'b1', 'c1');
  f.join('Hello');
  f.vector();
  const { container } = render(
    <StrictMode>
      <SharedField {...props(f.connection)} />
    </StrictMode>,
  );
  await waitFor(() => expect(container.querySelector('.cm-content')).not.toBeNull());
  expect(f.sent.filter((kind) => kind === TextFrame.SyncUpdate)).toHaveLength(1);
  close();
});

test('a socket that drops before the first sync gives up on live editing', async () => {
  const onUnavailable = vi.fn();
  const stateListeners = new Set<(s: string) => void>();
  const { connection } = fakeConnection();
  const on = connection.on.bind(connection);
  connection.on = ((event: 'state', fn: (s: string) => void) => {
    if (event !== 'state') return on(event, fn as never);
    stateListeners.add(fn);
    return () => stateListeners.delete(fn);
  }) as typeof connection.on;
  render(<SharedField {...props(connection)} onUnavailable={onUnavailable} />);
  await waitFor(() => expect(stateListeners.size).toBeGreaterThan(0));
  for (const fn of stateListeners) fn('connecting');
  await waitFor(() => expect(onUnavailable).toHaveBeenCalled());
});

const mountedContent = (container: HTMLElement) =>
  waitFor(() => {
    const el = container.querySelector<HTMLElement>('.cm-content');
    if (!el) throw new Error('not mounted');
    return el;
  });

test('a new document keeps the caret by offset, and the focus if it had it', async () => {
  const f = fakeConnection();
  const { container } = render(<SharedField {...props(f.connection)} saved="Hello world" />);
  await waitFor(() => expect(f.listening()).toBe(true));
  f.join('Hello world');
  const content = await mountedContent(container);
  const view = EditorView.findFromDOM(content);
  view?.focus();
  view?.dispatch({ selection: { anchor: 5 } });

  f.newEpoch('Hello world and more');
  // By the time the frame has been handled: a keystroke must not find the old view.
  const next = container.querySelector<HTMLElement>('.cm-content');
  expect(next).not.toBe(content);
  expect(next?.textContent).toBe('Hello world and more');
  const rebuilt = EditorView.findFromDOM(next as HTMLElement);
  expect(rebuilt?.state.selection.main.head).toBe(5);
  expect(rebuilt?.hasFocus).toBe(true);
});

test('a new document does not take a focus the field did not have', async () => {
  const f = fakeConnection();
  const { container } = render(<SharedField {...props(f.connection)} />);
  await waitFor(() => expect(f.listening()).toBe(true));
  f.join('Hello');
  await mountedContent(container);
  f.newEpoch('Hello again');
  const rebuilt = EditorView.findFromDOM(await mountedContent(container));
  expect(rebuilt?.hasFocus).toBe(false);
});

test('a caret past the end of a shorter new text lands at its end', async () => {
  const f = fakeConnection();
  const { container } = render(<SharedField {...props(f.connection)} saved="Hello world" />);
  await waitFor(() => expect(f.listening()).toBe(true));
  f.join('Hello world');
  await mountedContent(container);
  f.newEpoch('Hi');
  const rebuilt = EditorView.findFromDOM(await mountedContent(container));
  expect(rebuilt?.state.selection.main.head).toBe(2);
});

test('hands over what is unconfirmed: nothing while live, the edit once offline', async () => {
  const f = fakeConnection();
  let read: (() => Promise<((board: string) => string) | null>) | undefined;
  const { container } = render(
    <SharedField
      {...props(f.connection)}
      field="title"
      saved="T"
      unconfirmed={(r) => {
        read = r;
      }}
    />,
  );
  await waitFor(() => expect(f.listening()).toBe(true));
  f.joinField('title', 'T');
  const view = EditorView.findFromDOM(await mountedContent(container));
  expect(await read?.()).toBeNull();
  f.drop();
  view?.dispatch({ changes: { from: 1, insert: 'ext' } });
  expect((await read?.())?.('T')).toBe('Text');
});

test('a position keeps its offset before a change, and its distance from the end after one', () => {
  expect(keepPosition(5, 'Hello world', 'Hello world and more')).toBe(5);
  expect(keepPosition(11, 'Hello world', 'Oh Hello world')).toBe(14);
  // The real case: I was at the end, and a merge put someone's word in the middle.
  expect(keepPosition(22, 'seed alpha bravo delta', 'seed alpha charlie bravo delta')).toBe(30);
  expect(keepPosition(18, 'seed alpha charlie bravo', 'seed alpha charlie bravo delta')).toBe(18);
  expect(keepPosition(11, 'Hello world', 'Hi')).toBe(2);
  expect(keepPosition(4, 'aaXbb', 'ccc')).toBe(3); // neither side is the same: the offset, inside the text
  expect(keepPosition(0, 'abc', '')).toBe(0);
});

test('the title takes the focus when its text arrives, unless I went to another field while it was on its way', async () => {
  const g = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  // The text arrives outside any act(): React renders the editor in a task of its own, as it does in the app.
  g.IS_REACT_ACT_ENVIRONMENT = false;
  try {
    for (const elsewhere of [false, true]) {
      const f = fakeConnection();
      const { container, unmount } = render(
        <>
          <SharedField {...props(f.connection)} field="title" label="Title" saved="Hello" />
          <input aria-label="Impact" />
        </>,
      );
      await waitFor(() => expect(f.listening()).toBe(true));
      f.joinField('title', 'Hello');
      // Between the text arriving and the editor being drawn, I click into another field of the modal.
      const other = container.querySelector<HTMLInputElement>('input[aria-label="Impact"]');
      if (elsewhere) other?.focus();
      const view = EditorView.findFromDOM(await mountedContent(container));
      expect(view?.hasFocus, elsewhere ? 'the title left my field alone' : 'the title took the focus').toBe(!elsewhere);
      if (elsewhere) expect(document.activeElement).toBe(other);
      unmount();
    }
  } finally {
    g.IS_REACT_ACT_ENVIRONMENT = true;
  }
});

test('a title that left my field alone does not take the focus at a later rebuild either', async () => {
  const g = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  g.IS_REACT_ACT_ENVIRONMENT = false;
  try {
    const f = fakeConnection();
    const { container } = render(
      <>
        <SharedField {...props(f.connection)} field="title" label="Title" saved="Hello" />
        <input aria-label="Impact" />
      </>,
    );
    await waitFor(() => expect(f.listening()).toBe(true));
    f.joinField('title', 'Hello');
    const other = container.querySelector<HTMLInputElement>('input[aria-label="Impact"]');
    other?.focus();
    const first = EditorView.findFromDOM(await mountedContent(container));
    expect(first?.hasFocus).toBe(false);
    // I leave that field (the focus goes to the page), then the title is rebuilt on a new document.
    other?.blur();
    f.joinField('title', 'Hello again', 'e-later');
    await waitFor(() =>
      expect(EditorView.findFromDOM(container.querySelector('.cm-content') as HTMLElement)?.state.doc.toString()).toBe(
        'Hello again',
      ),
    );
    const rebuilt = EditorView.findFromDOM(await mountedContent(container));
    expect(rebuilt).not.toBe(first);
    expect(rebuilt?.hasFocus).toBe(false);
  } finally {
    g.IS_REACT_ACT_ENVIRONMENT = true;
  }
});
