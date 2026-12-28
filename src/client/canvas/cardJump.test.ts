import { expect, test } from 'vitest';
import { planCardJump } from './cardJump';
import { PRESET_ZOOM } from './zoom';

const t = { boardId: 'owner', cardId: 'c9' };
const r = { x: 0, y: 0, w: 800, h: 600 };

test('a known card is centred, at least at close zoom', () => {
  expect(planCardJump(t, { cardCentre: { x: 500, y: 300 }, frame: r }, 0.3)).toEqual({
    type: 'center',
    x: 500,
    y: 300,
    zoom: PRESET_ZOOM.close,
  });
});
test('a closer zoom is kept', () => {
  expect(planCardJump(t, { cardCentre: { x: 1, y: 2 }, frame: null }, 1.5)).toMatchObject({ zoom: 1.5 });
});
test('a card that is not drawn brings its board frame into view', () => {
  expect(planCardJump(t, { cardCentre: null, frame: r }, 1)).toEqual({ type: 'fit', rect: r });
});
test('a board that is not on the canvas plans nothing', () => {
  expect(planCardJump(t, { cardCentre: null, frame: null }, 1)).toBeNull();
});
