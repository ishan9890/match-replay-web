import { pointAt, type Clip, type MatchEvent, type Side } from './clip';

/** Faster than any footballer: a jump like this is a tracking error, not a run. */
const IMPOSSIBLE_MPS = 12;
/** Speed is measured across this many seconds, so small position errors cancel out. */
const SPEED_WINDOW_S = 0.6;

/** Speed in km/h at a time, or null when the positions needed are missing. */
export function speedAt(clip: Clip, object: number, t: number): number | null {
  const half = Math.max(1, Math.round((SPEED_WINDOW_S / 2) * clip.fps));
  const frame = Math.round(t * clip.fps);
  const a = pointAt(clip, object, frame - half);
  const b = pointAt(clip, object, frame + half);
  if (!a || !b) return null;
  const mps = Math.hypot(b[0] - a[0], b[1] - a[1]) / ((2 * half) / clip.fps);
  return mps > IMPOSSIBLE_MPS ? null : mps * 3.6;
}

export interface PlayerTotals {
  distance: number;
  topSpeed: number | null;
}

/** Distance in metres and top speed in km/h across the whole clip. */
export function playerTotals(clip: Clip, object: number): PlayerTotals {
  let distance = 0;
  let topSpeed: number | null = null;
  // Steps of about 0.2 s: adding up every frame would count measurement wobble as running.
  const step = Math.max(1, Math.round(clip.fps / 5));
  for (let f = step; f < clip.frameCount; f += step) {
    const a = pointAt(clip, object, f - step);
    const b = pointAt(clip, object, f);
    if (a && b) {
      const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if ((d * clip.fps) / step <= IMPOSSIBLE_MPS) distance += d;
    }
    const speed = speedAt(clip, object, f / clip.fps);
    if (speed !== null && (topSpeed === null || speed > topSpeed)) topSpeed = speed;
  }
  return { distance, topSpeed };
}

/** Each team's share of the frames where the ball was in play, up to a time. */
export function possessionShare(clip: Clip, t = clip.duration): Record<Side, number> | null {
  let home = 0;
  let away = 0;
  const last = Math.min(clip.frameCount - 1, Math.floor(t * clip.fps));
  for (let f = 0; f <= last; f++) {
    if (clip.possession[f] === 'h') home++;
    else if (clip.possession[f] === 'a') away++;
  }
  return home + away ? { home: home / (home + away), away: away / (home + away) } : null;
}

export interface Spell {
  owner: 'h' | 'a' | '-';
  from: number;
  to: number;
}

/** Unbroken stretches of possession, in seconds. */
export function possessionSpells(clip: Clip): Spell[] {
  const spells: Spell[] = [];
  for (let f = 0; f < clip.frameCount; f++) {
    const owner = clip.possession[f] as Spell['owner'];
    const last = spells.at(-1);
    if (last?.owner === owner) last.to = Math.min((f + 1) / clip.fps, clip.duration);
    else spells.push({ owner, from: f / clip.fps, to: Math.min((f + 1) / clip.fps, clip.duration) });
  }
  return spells;
}

export function scoreAt(clip: Clip, t: number): [number, number] {
  const score: [number, number] = [...clip.score];
  for (const e of clip.events) if (e.kind === 'goal' && e.t <= t) score[e.side === 'home' ? 0 : 1]++;
  return score;
}

/** The latest event that has happened, for highlighting the list. */
export function currentEvent(events: MatchEvent[], t: number): number {
  let found = -1;
  for (let i = 0; i < events.length && events[i].t <= t + 1e-6; i++) found = i;
  return found;
}

/** Match clock the way football writes it: 90+2:05 in stoppage time. */
export function matchClock(seconds: number, half: 1 | 2): string {
  const end = half === 1 ? 45 : 90;
  const s = Math.floor(seconds);
  const pad = (n: number) => String(n).padStart(2, '0');
  const over = s - end * 60;
  return over >= 0 ? `${end}+${Math.floor(over / 60)}:${pad(over % 60)}` : `${Math.floor(s / 60)}:${pad(s % 60)}`;
}
