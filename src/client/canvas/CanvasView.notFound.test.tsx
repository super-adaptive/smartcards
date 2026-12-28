// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';

const hooks = vi.hoisted(() => ({ useCanvas: vi.fn(), useRoles: vi.fn() }));
vi.mock('../live/useCanvas', () => ({ useCanvas: hooks.useCanvas }));
vi.mock('./roles', async (orig) => ({ ...(await orig<typeof import('./roles')>()), useRoles: hooks.useRoles }));

import { WithSession } from '../testSession';
import { CanvasView } from './CanvasView';

afterEach(cleanup);

const state = (over: object) => ({
  doc: null,
  boards: new Map(),
  error: null,
  missing: false,
  boardErrors: new Map(),
  listed: false,
  known: [],
  canvasLost: null,
  accessVersion: 0,
  retry: () => {},
  ...over,
});

test('a canvas that is missing or deleted says so and links to the Overview', () => {
  hooks.useCanvas.mockReturnValue(state({ error: 'canvas "gone" not found', missing: true }));
  hooks.useRoles.mockReturnValue({ ready: false, value: null, error: null });
  render(
    <WithSession>
      <CanvasView canvasId="gone" />
    </WithSession>,
  );
  expect(screen.getByText('Canvas not found')).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Back to the Overview' }).getAttribute('href')).toBe('/');
});
