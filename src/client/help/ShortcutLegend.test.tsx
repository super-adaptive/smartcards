// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ReactFlowProvider } from '@xyflow/react';
import { useState } from 'react';
import { afterEach, describe, expect, test } from 'vitest';
import { ShortcutLegend, ShortcutLegendButton, useLegendKey } from './ShortcutLegend';

afterEach(cleanup);

function Harness({ readOnly, canManage }: { readOnly?: boolean; canManage?: boolean }) {
  const [open, setOpen] = useState(false);
  useLegendKey(() => setOpen((o) => !o));
  return (
    <ReactFlowProvider>
      <input aria-label="field" />
      <div data-no-shortcuts="">
        <button type="button">inside</button>
      </div>
      <ShortcutLegendButton open={open} onClick={() => setOpen((o) => !o)} />
      <ShortcutLegend open={open} onClose={() => setOpen(false)} readOnly={readOnly} canManage={canManage} />
    </ReactFlowProvider>
  );
}

describe('ShortcutLegend', () => {
  test('renders nothing when closed', () => {
    render(<Harness />);
    expect(screen.queryByTestId('shortcut-legend')).toBeNull();
  });

  test('? opens and closes it, ✕ closes it', async () => {
    render(<Harness />);
    await userEvent.keyboard('?');
    expect(screen.getByTestId('shortcut-legend')).toBeTruthy();
    expect(screen.getByText('During a meeting')).toBeTruthy();
    await userEvent.keyboard('?');
    expect(screen.queryByTestId('shortcut-legend')).toBeNull();
    await userEvent.keyboard('?');
    await userEvent.click(screen.getByRole('button', { name: 'Close shortcuts' }));
    expect(screen.queryByTestId('shortcut-legend')).toBeNull();
  });

  test('? typed in a field or a dialog does not open it', async () => {
    render(<Harness />);
    await userEvent.click(screen.getByLabelText('field'));
    await userEvent.keyboard('?');
    expect((screen.getByLabelText('field') as HTMLInputElement).value).toBe('?');
    await userEvent.click(screen.getByText('inside'));
    await userEvent.keyboard('?');
    expect(screen.queryByTestId('shortcut-legend')).toBeNull();
  });

  test('viewers see the board-changing keys greyed out as editors only', async () => {
    render(<Harness readOnly />);
    await userEvent.keyboard('?');
    const locked = screen.getByTestId('shortcut-legend').querySelectorAll('.locked');
    expect(locked.length).toBe(6);
    expect(screen.getAllByText(/\(editors only\)/).length).toBe(6);
    expect(screen.queryByText(/\(admins only\)/)).toBeNull();
  });

  test('people who cannot manage the board see Board settings greyed out as admins only', async () => {
    render(<Harness canManage={false} />);
    await userEvent.keyboard('?');
    // Board settings, and accepting and rejecting a proposal.
    expect(screen.getAllByText(/\(admins only\)/).length).toBe(3);
    expect(screen.getByText(/board settings/).closest('.locked')).toBeTruthy();
    expect(screen.queryByText(/\(editors only\)/)).toBeNull();
  });

  test('the button shows state and controls the panel; the panel is a region without a focus move', async () => {
    render(<Harness />);
    const button = screen.getByRole('button', { name: 'Keyboard shortcuts' });
    expect(button.getAttribute('aria-expanded')).toBe('false');
    await userEvent.click(button);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(button.getAttribute('aria-controls')).toBe('shortcut-legend');
    expect(screen.getByRole('region', { name: 'Keyboard shortcuts' }).id).toBe('shortcut-legend');
    expect(document.activeElement).toBe(button);
  });

  test('editors see no greyed-out line', async () => {
    render(<Harness />);
    await userEvent.keyboard('?');
    expect(screen.getByTestId('shortcut-legend').querySelectorAll('.locked').length).toBe(0);
  });
});
