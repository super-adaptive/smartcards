// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { LINK_TYPES } from '../../shared/links';
import { makeBoard } from '../../shared/testing';
import { pickerKeys, RelationPicker } from './RelationPicker';

test('relation types sharing a first letter get unique keys, digits as the fallback', () => {
  const t = (name: string) => ({ id: name.toLowerCase(), name, color: '#000000', line: 'solid' as const });
  expect(pickerKeys([t('Blocks'), t('Bypasses'), t('Needs'), t('Breaks')])).toEqual(['b', '1', 'n', '2']);
  expect(pickerKeys([t('Blocks'), t('Relates to')])).toEqual(['b', 'r']);
});

describe('RelationPicker for links', () => {
  afterEach(cleanup);
  test('RelationPicker offers the link types and says when the link will wait', async () => {
    const onPick = vi.fn();
    render(
      <RelationPicker
        board={makeBoard()}
        at={{ x: 1, y: 2 }}
        fromTitle="B"
        toTitle="A"
        types={LINK_TYPES}
        outcome="Waits for an ADMIN of Platform"
        onPick={onPick}
        onClose={() => {}}
      />,
    );
    const names = within(screen.getByTestId('relation-picker'))
      .getAllByRole('button')
      .map((b) => b.textContent);
    expect(names).toHaveLength(LINK_TYPES.length);
    expect(names.join(' ')).toContain('B blocks A');
    expect(screen.getByTestId('relation-picker-outcome').textContent).toBe('Waits for an ADMIN of Platform');
    await userEvent.click(screen.getAllByRole('button')[0] as HTMLElement);
    expect(onPick).toHaveBeenCalledWith(LINK_TYPES[0]?.id);
  });
  test('without an outcome there is no line', () => {
    render(
      <RelationPicker
        board={makeBoard()}
        at={{ x: 1, y: 2 }}
        fromTitle="B"
        toTitle="A"
        onPick={() => {}}
        onClose={() => {}}
      />,
    );
    expect(screen.queryByTestId('relation-picker-outcome')).toBeNull();
  });
});

describe('RelationPicker sentences', () => {
  afterEach(cleanup);
  test('each option is the sentence the link will make', () => {
    render(
      <RelationPicker
        board={makeBoard()}
        at={{ x: 1, y: 2 }}
        fromTitle="B"
        toTitle="A"
        types={LINK_TYPES}
        onPick={() => {}}
        onClose={() => {}}
      />,
    );
    const buttons = within(screen.getByTestId('relation-picker')).getAllByRole('button');
    expect(buttons.map((b) => b.textContent)).toEqual(['BB blocks A', 'NB needs A', 'RB relates to A']);
    expect(buttons.map((b) => b.querySelector('kbd')?.textContent)).toEqual(['B', 'N', 'R']);
  });
  test('a long title is cut with an ellipsis and the key stays visible', () => {
    const long = 'x'.repeat(60);
    render(
      <RelationPicker
        board={makeBoard()}
        at={{ x: 1, y: 2 }}
        fromTitle={long}
        toTitle="A"
        types={LINK_TYPES}
        onPick={() => {}}
        onClose={() => {}}
      />,
    );
    const first = screen.getAllByRole('button')[0] as HTMLElement;
    expect(first.querySelector('kbd')).not.toBeNull();
    expect(first.querySelector('.picker-sentence')).not.toBeNull();
    expect(first.title).toBe(`${long} blocks A`);
  });
});
