import { describe, expect, test } from 'vitest';
import { Projection, type Camera } from '../src/project';

const pitch = { length: 105, width: 68 };
const at = (camera: Camera) => new Projection(camera, pitch, { width: 1000, height: 1000 / Projection.aspect(camera, pitch) });

describe.each<Camera>(['stand', 'top', 'upright'])('camera: %s', (camera) => {
  test('keeps all four corners inside the picture', () => {
    const p = at(camera);
    for (const x of [-52.5, 52.5])
      for (const y of [-34, 34]) {
        const [left, top] = p.toScreen([x, y], 2.44);
        expect(left).toBeGreaterThan(0);
        expect(left).toBeLessThan(p.size.width);
        expect(top).toBeGreaterThan(0);
        expect(top).toBeLessThan(p.size.height);
      }
  });
});

test('from the stand, the near side is larger and lower', () => {
  const p = at('stand');
  expect(p.scaleAt([0, -34])).toBeGreaterThan(p.scaleAt([0, 34]));
  expect(p.toScreen([0, -34])[1]).toBeGreaterThan(p.toScreen([0, 34])[1]);
});

test('straight lines stay straight from the stand', () => {
  const p = at('stand');
  const [a, b, c] = [-30, 0, 30].map((v) => p.toScreen([v, v]));
  expect((b[1] - a[1]) / (b[0] - a[0])).toBeCloseTo((c[1] - b[1]) / (c[0] - b[0]));
});

test('every camera keeps left and right the same way round', () => {
  expect(at('top').toScreen([10, 0])[0]).toBeGreaterThan(500);
  expect(at('stand').toScreen([10, 0])[0]).toBeGreaterThan(500);
  // Turned a quarter: the right-hand goal is at the top, and the far touchline on the left.
  expect(at('upright').toScreen([10, 0])[1]).toBeLessThan(at('upright').toScreen([0, 0])[1]);
  expect(at('upright').toScreen([0, 10])[0]).toBeLessThan(500);
});
