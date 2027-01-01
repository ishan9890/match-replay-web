import { describe as group, expect, test } from 'vitest';
import { currentEvent, matchClock, playerTotals, possessionShare, possessionSpells, scoreAt, speedAt } from '../src/analysis';
import { MISSING, decodeClip, pointAt, pointAtTime, type ClipFile, type MatchEvent } from '../src/clip';
import { describe } from '../src/words';

const FPS = 10;

/** One home player running at `mps` along the pitch, one away player standing still. */
function file(mps = 5, seconds = 10, edit?: (xy: Int16Array) => void): ClipFile {
  const frameCount = seconds * FPS + 1;
  const xy = new Int16Array(frameCount * 3 * 2);
  for (let f = 0; f < frameCount; f++) xy.set([0, 0, Math.round((f / FPS) * mps * 100), 100, -500, -250], f * 6);
  edit?.(xy);
  const team = (name: string) => ({ name, short: name, colour: '#fff', ink: '#000', glow: '#fff' });
  return {
    version: 1, id: 'x', title: 'X', fps: FPS, frameCount, clock: 0, half: 1, score: [1, 0],
    match: { competition: '', date: '', home: team('Home'), away: team('Away') },
    pitch: { length: 105, width: 68 },
    players: [
      { id: 'a', side: 'home', number: 9, name: 'Runner', keeper: false },
      { id: 'b', side: 'away', number: 1, name: 'Keeper', keeper: true },
    ],
    events: [], positions: Buffer.from(xy.buffer).toString('base64'), possession: 'h'.repeat(frameCount),
  };
}
const event = (t: number, kind: MatchEvent['kind'], rest: Partial<MatchEvent> = {}): MatchEvent =>
  ({ t, kind, side: 'home', player: 'a', receiver: null, success: null, ...rest });

group('reading a clip', () => {
  test('keeps negative and positive positions', () => {
    const clip = decodeClip(file());
    expect(pointAt(clip, 1, 10)).toEqual([5, 1]);
    expect(pointAt(clip, 2, 0)).toEqual([-5, -2.5]);
  });
  test('blends between frames and stops at the ends', () => {
    const clip = decodeClip(file());
    expect(pointAtTime(clip, 1, 1.05)![0]).toBeCloseTo(5.25);
    expect(pointAtTime(clip, 1, 99)![0]).toBe(50);
    expect(pointAtTime(clip, 1, -5)![0]).toBe(0);
  });
  test('reports a missing position as missing, not as the centre spot', () => {
    const clip = decodeClip(file(5, 10, (xy) => xy.fill(MISSING, 2, 4)));
    expect(pointAt(clip, 1, 0)).toBeNull();
  });
  test('refuses a damaged or newer file', () => {
    expect(() => decodeClip({ ...file(), frameCount: 5 })).toThrow('incomplete');
    expect(() => decodeClip({ ...file(), possession: 'h' })).toThrow('incomplete');
    expect(() => decodeClip({ ...file(), version: 2 as 1 })).toThrow('format 2');
  });
});

group('numbers', () => {
  test('speed and distance match a known run', () => {
    const clip = decodeClip(file(5));
    expect(speedAt(clip, 1, 5)).toBeCloseTo(18);
    expect(playerTotals(clip, 1).distance).toBeCloseTo(50);
    expect(playerTotals(clip, 1).topSpeed).toBeCloseTo(18);
    expect(playerTotals(clip, 2)).toEqual({ distance: 0, topSpeed: 0 });
  });
  test('speed is unknown at the edges and for impossible jumps', () => {
    expect(speedAt(decodeClip(file(5)), 1, 0)).toBeNull();
    const impossible = decodeClip(file(20));
    expect(speedAt(impossible, 1, 5)).toBeNull();
    expect(playerTotals(impossible, 1)).toEqual({ distance: 0, topSpeed: null });
  });
  test('possession ignores time when the ball is out of play', () => {
    const possession = 'h'.repeat(30) + '-'.repeat(41) + 'a'.repeat(30);
    const clip = decodeClip({ ...file(), possession });
    expect(possessionShare(clip)).toEqual({ home: 0.5, away: 0.5 });
    expect(possessionShare(clip, 2)).toEqual({ home: 1, away: 0 });
    expect(possessionSpells(clip)).toEqual([
      { owner: 'h', from: 0, to: 3 }, { owner: '-', from: 3, to: 7.1 }, { owner: 'a', from: 7.1, to: 10 },
    ]);
    expect(possessionShare(decodeClip({ ...file(), possession: '-'.repeat(101) }))).toBeNull();
  });
  test('the score changes at the goal and changes back when you rewind', () => {
    const clip = decodeClip({ ...file(), events: [event(4, 'goal', { side: 'away' })] });
    expect(scoreAt(clip, 3.9)).toEqual([1, 0]);
    expect(scoreAt(clip, 4)).toEqual([1, 1]);
    expect(scoreAt(clip, 0)).toEqual([1, 0]);
  });
  test('finds the latest event', () => {
    const events = [event(1, 'pass'), event(3, 'shot')];
    expect([0, 1, 2, 3, 9].map((t) => currentEvent(events, t))).toEqual([-1, 0, 0, 1, 1]);
  });
});

test.each([[0, 1, '0:00'], [1805, 1, '30:05'], [2705, 1, '45+0:05'], [2705, 2, '45:05'], [5525, 2, '90+2:05']] as const)(
  'clock %i in half %i reads %s', (s, half, text) => expect(matchClock(s, half)).toBe(text));

test('describes events in plain words', () => {
  const clip = decodeClip(file());
  expect(describe(clip, event(0, 'pass', { receiver: 'b', success: true }))).toEqual({ what: 'Pass', who: 'Runner to Keeper' });
  expect(describe(clip, event(0, 'pass', { success: false }))).toEqual({ what: 'Pass lost', who: 'Runner' });
  expect(describe(clip, event(0, 'corner', { player: null }))).toEqual({ what: 'Corner', who: 'Home' });
});
