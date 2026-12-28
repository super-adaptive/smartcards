import { describe, expect, test } from 'vitest';
import { type Area, areaAround, areaAt, areaErrors, areaFit, areaMembers, freeAreaSpot } from './areas';
import { createCanvasDoc } from './canvas';

const area = (over: Partial<Area> = {}): Area => ({
  id: 'ar',
  title: 'Area',
  x: 0,
  y: 0,
  width: 480,
  height: 320,
  ...over,
});
const docWith = (areas: Area[]) => ({ ...createCanvasDoc('cv', 'Canvas', '', null), areas });
const png = 'data:image/png;base64,AAAA';

describe('areaFit', () => {
  test('grows to hold a padded frame', () => {
    expect(areaFit({ x: 0, y: 0, w: 480, h: 320 }, [{ x: 100, y: 200, w: 1000, h: 500 }])).toEqual({
      x: 0,
      y: 0,
      w: 1148,
      h: 748,
    });
    const left = areaFit({ x: 0, y: 0, w: 480, h: 320 }, [{ x: -200, y: 50, w: 300, h: 200 }]);
    expect(left).toMatchObject({ x: -248, y: -62 });
  });

  test('never shrinks', () => {
    const rect = { x: 0, y: 0, w: 2000, h: 1000 };
    expect(areaFit(rect, [{ x: 500, y: 500, w: 100, h: 100 }])).toEqual(rect);
  });
});

test('areaAround is at least the minimum', () => {
  expect(areaAround([{ x: 0, y: 0, w: 100, h: 100 }])).toEqual({ x: -48, y: -112, w: 480, h: 320 });
});

test('areaAt finds the area under a point', () => {
  const d = docWith([area({ id: 'l', x: 0 }), area({ id: 'r', x: 480 })]);
  expect(areaAt(d, { x: 10, y: 10 })?.id).toBe('l');
  expect(areaAt(d, { x: 480, y: 10 })?.id).toBe('r');
  expect(areaAt(d, { x: 960, y: 10 })).toBeNull();
  expect(areaAt(d, { x: 10, y: 0 })?.id).toBe('l');
  expect(areaAt(d, { x: 10, y: 319 })?.id).toBe('l');
  expect(areaAt(d, { x: 10, y: 320 })).toBeNull();
  expect(areaAt(d, { x: 10, y: -1 })).toBeNull();
  expect(areaAt(docWith([]), { x: 0, y: 0 })).toBeNull();
});

test('areaMembers lists the boards placed in an area, sorted', () => {
  const placements = {
    b: { x: 0, y: 0, areaId: 'ar' },
    a: { x: 0, y: 0, areaId: 'ar' },
    c: { x: 0, y: 0, areaId: null },
  };
  expect(areaMembers({ placements }, 'ar')).toEqual(['a', 'b']);
});

test('freeAreaSpot centres when free and goes below everything when not', () => {
  const size = { width: 1900, height: 1100 };
  expect(freeAreaSpot(docWith([]), [], { x: 1000, y: 500 }, size)).toEqual({ x: 50, y: -50 });
  expect(freeAreaSpot(docWith([]), [{ x: 0, y: 0, w: 2000, h: 1000 }], { x: 1000, y: 500 }, size)).toEqual({
    x: 0,
    y: 1400,
  });
  expect(freeAreaSpot(docWith([area()]), [], { x: 200, y: 100 }, size)).toEqual({ x: 0, y: 720 });
});

describe('areaErrors', () => {
  const errs = (...areas: Area[]) => areaErrors(docWith(areas));

  test('a valid area has none', () => {
    expect(errs(area({ icon: 'Users', color: 'blue', description: 'd' }))).toEqual([]);
  });

  test('refuses overlapping areas, bad ids, titles, sizes and looks', () => {
    expect(errs(area({ id: 'a' }), area({ id: 'b', x: 479 }))).toEqual(['area a overlaps area b']);
    expect(errs(area({ id: 'a' }), area({ id: 'b', x: 480 }))).toEqual([]);
    expect(errs(area({ id: 'bad id' }))[0]).toContain('area bad id: id must match');
    expect(errs(area(), area())[0]).toBe('area ar: duplicate id');
    expect(errs(area({ title: ' ' }))).toEqual(['area ar: title must be 1 to 120 characters']);
    expect(errs(area({ title: 'x'.repeat(120) }))).toEqual([]);
    expect(errs(area({ title: 'x'.repeat(121) }))).toEqual(['area ar: title must be 1 to 120 characters']);
    expect(errs(area({ description: 'x'.repeat(2001) }))).toEqual([
      'area ar: description must be at most 2000 characters',
    ]);
    expect(errs(area({ width: 479 }))[0]).toContain('area ar: size');
    expect(errs(area({ height: 320.5 }))[0]).toContain('area ar: size');
    expect(errs(area({ x: 1.5 }))[0]).toContain('area ar: position');
    expect(errs(area({ x: 2_000_000 }))[0]).toContain('area ar: position');
    expect(errs(area({ x: 1_000_000, y: -1_000_000 }))).toEqual([]);
    expect(errs(area({ x: 1_000_001 }))[0]).toContain('area ar: position');
    expect(errs(area({ width: 480, height: 320 }))).toEqual([]);
    expect(errs(area({ height: 319 }))[0]).toContain('area ar: size');
    expect(errs(area({ icon: 'Nope' }))).toEqual(['area ar: unknown icon "Nope"']);
    expect(errs(area({ icon: 'Users', image: png }))).toEqual(['area ar: has both an icon and an image']);
    expect(errs(area({ color: 'pink' as never }))).toEqual(['area ar: unknown color "pink"']);
  });

  test('at most 64 areas', () => {
    expect(errs(...Array.from({ length: 64 }, (_, i) => area({ id: `a${i}`, x: i * 480 })))).toEqual([]);
    const many = Array.from({ length: 65 }, (_, i) => area({ id: `a${i}`, x: i * 480 }));
    expect(errs(...many)).toEqual(['a canvas holds at most 64 areas']);
  });
});
