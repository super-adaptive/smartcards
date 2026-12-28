// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import type { PresenceEntry } from '../../shared/live';
import { PresenceAvatar, PresenceBar } from './PresenceBar';
import { PresenceStore } from './PresenceStore';

afterEach(cleanup);

const person = (n: number): PresenceEntry => ({
  key: `person:p${n}`,
  name: `Person ${n}`,
  kind: 'person',
  cardIds: [],
});
const agent = (doing?: string): PresenceEntry => ({ key: 'agent:bot', name: 'Bot', kind: 'agent', cardIds: [], doing });

function bar(entries: PresenceEntry[], meKey: string | null = null) {
  const store = new PresenceStore(meKey);
  store.apply(entries);
  return render(<PresenceBar store={store} />);
}

test('PresenceBar: round for people, square for agents, collapses past 8 to +N', () => {
  const { container } = bar([...Array.from({ length: 9 }, (_, i) => person(i)), agent()]);
  expect(container.querySelectorAll('.pres-av')).toHaveLength(8);
  expect(container.querySelector('.pres-more')?.textContent).toBe('+2');
  expect(container.querySelectorAll('.pres-av.person')).toHaveLength(8);
  cleanup();
  const small = bar([person(1), agent()]);
  expect(small.container.querySelectorAll('.pres-av.agent')).toHaveLength(1);
});

test('PresenceBar leaves out me', () => {
  const { container } = bar([person(1), person(2)], 'person:p1');
  expect(container.querySelectorAll('.pres-av')).toHaveLength(1);
});

test('PresenceBar renders nothing when I am alone', () => {
  const { container } = bar([person(1)], 'person:p1');
  expect(container.firstChild).toBeNull();
});

test('an agent shows its "doing" text in its tooltip, as text', () => {
  const { container } = bar([agent('<b>sorting</b> the lane')]);
  const el = container.querySelector('.pres-av.agent') as HTMLElement;
  expect(el.title).toBe('Bot: <b>sorting</b> the lane');
  expect(container.querySelector('b')).toBeNull();
});

test('only a small agent avatar pulses; a person on a card does not', () => {
  const { container } = render(
    <>
      <PresenceAvatar entry={person(1)} small />
      <PresenceAvatar entry={agent()} small />
      <PresenceAvatar entry={agent()} />
    </>,
  );
  expect(container.querySelectorAll('.working')).toHaveLength(1);
  expect(container.querySelector('.working')?.classList.contains('agent')).toBe(true);
});
