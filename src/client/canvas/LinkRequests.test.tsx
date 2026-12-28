// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import { ApiError } from '../api';
import { LinksContext } from './boardContexts';
import { LinkRequests } from './LinkRequests';
import { rolesOf, testLink, testLinks } from './linkTesting';
import { type Roles, RolesContext } from './roles';

afterEach(cleanup);

function setup(
  roles: Roles | null,
  links = [testLink('l1'), testLink('l2', { approval: 'admin', to: { boardId: 'b', cardId: 'b2' } })],
  boardId = 'b',
) {
  const sendLink = vi.fn().mockResolvedValue(undefined);
  render(
    <RolesContext.Provider value={roles}>
      <LinksContext.Provider value={testLinks(links, sendLink)}>
        <LinkRequests boardId={boardId} />
      </LinksContext.Provider>
    </RolesContext.Provider>,
  );
  return sendLink;
}

test('LinkRequests enables Approve and Reject only for those who may decide that level', async () => {
  const send = setup(rolesOf({ a: 'editor', b: 'editor' }));
  const editorLevel = screen.getByTestId('link-request-l1');
  const adminLevel = screen.getByTestId('link-request-l2');
  const button = (row: HTMLElement, name: string) =>
    row.querySelector<HTMLButtonElement>(`button:nth-of-type(${name === 'Approve' ? 1 : 2})`);
  expect(button(editorLevel, 'Approve')?.disabled).toBe(false);
  expect(button(adminLevel, 'Approve')?.disabled).toBe(true);
  expect(adminLevel.textContent).toContain('Needs an ADMIN');
  expect(editorLevel.textContent).not.toContain('Needs an');
  await userEvent.click(button(editorLevel, 'Approve') as HTMLElement);
  expect(send).toHaveBeenCalledWith({ type: 'link.decide', linkId: 'l1', state: 'active' });
  await userEvent.click(button(editorLevel, 'Reject') as HTMLElement);
  expect(send).toHaveBeenLastCalledWith({ type: 'link.decide', linkId: 'l1', state: 'rejected' });
});

test('LinkRequests is read-only for a VIEWER', () => {
  setup(rolesOf({ a: 'viewer', b: 'viewer' }));
  for (const b of screen.getAllByRole('button')) expect((b as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByTestId('link-request-l1').textContent).toContain('Needs an EDITOR');
});

test('Withdraw and Dismiss send link.remove through this board', async () => {
  const links = [
    testLink('w1'),
    testLink('d1', {
      state: 'rejected',
      decidedBy: { by: { kind: 'person', personId: 'p-pat' }, at: '2026-11-08T11:00:00.000Z' },
    }),
  ];
  const send = setup(rolesOf({ a: 'editor', b: 'viewer' }), links, 'a');
  await userEvent.click(screen.getByRole('button', { name: 'Withdraw' }));
  expect(send).toHaveBeenCalledWith({ type: 'link.remove', linkId: 'w1', boardId: 'a' });
  await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
  expect(send).toHaveBeenLastCalledWith({ type: 'link.remove', linkId: 'd1', boardId: 'a' });
  expect(screen.getByTestId('link-sent-d1').textContent).toContain('Rejected by');
});

test('LinkRequests shows a refusal in its notice line', async () => {
  const send = setup(null);
  send.mockRejectedValue(new ApiError(409, 'link "l1" is already active'));
  await userEvent.click(screen.getAllByRole('button', { name: /^Approve/ })[0] as HTMLElement);
  expect((await screen.findByTestId('link-requests-notice')).textContent).toContain('is already active');
});

test('Withdraw and Dismiss are disabled for someone who can write neither end', () => {
  setup(rolesOf({ a: 'viewer', b: 'viewer' }), [testLink('w1')], 'a');
  expect((screen.getByRole('button', { name: 'Withdraw' }) as HTMLButtonElement).disabled).toBe(true);
});

test('Approve and Reject have their own names and point at why they are disabled', () => {
  setup(rolesOf({ a: 'editor', b: 'editor' }));
  const approve = screen.getByRole('button', { name: /^Approve Card a1 .* Card b1$/ }) as HTMLButtonElement;
  expect(approve.disabled).toBe(false);
  const names = screen.getAllByRole('button', { name: /^Approve/ });
  expect(names).toHaveLength(2);
  const blocked = screen.getByTestId('link-request-l2').querySelector('button') as HTMLButtonElement;
  expect(blocked.disabled).toBe(true);
  expect(document.getElementById(blocked.getAttribute('aria-describedby') ?? '')?.textContent).toBe('Needs an ADMIN');
});

test('a link request reads as a sentence, source first', () => {
  setup(rolesOf({ a: 'editor', b: 'editor' }));
  const text = screen.getByTestId('link-request-l1').textContent ?? '';
  expect(text).toContain('Card a1 (Alpha) blocks Card b1 (Beta)');
  expect(text).not.toMatch(/[←→]/);
});
