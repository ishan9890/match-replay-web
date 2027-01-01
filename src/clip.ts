/** One short piece of a match: positions for every frame plus what happened. */
export type Side = 'home' | 'away';

export interface Player {
  id: string;
  side: Side;
  number: number;
  name: string;
  keeper: boolean;
}

export type EventKind = 'pass' | 'shot' | 'goal' | 'tackle' | 'foul' | 'corner' | 'throw' | 'freekick' | 'goalkick' | 'kickoff' | 'penalty';

export interface MatchEvent {
  /** Seconds from the start of the clip. */
  t: number;
  kind: EventKind;
  side: Side;
  player: string | null;
  receiver: string | null;
  /** Did it come off? null when the data does not say. */
  success: boolean | null;
}

export interface Team {
  name: string;
  short: string;
  colour: string;
  ink: string;
  /** Brighter version of the team colour, for thin trails on the grass. */
  glow: string;
}

export interface ClipFile {
  version: 1;
  id: string;
  title: string;
  match: { competition: string; date: string; home: Team; away: Team };
  /** Score when the clip starts. */
  score: [number, number];
  /** Match clock, in seconds, when the clip starts. */
  clock: number;
  /** 1 or 2. Needed to write stoppage time correctly. */
  half: 1 | 2;
  fps: number;
  frameCount: number;
  pitch: { length: number; width: number };
  players: Player[];
  events: MatchEvent[];
  /** Base64 little-endian int16 centimetres: frame, then ball and players, then x and y. */
  positions: string;
  /** One character per frame: h, a, or - when the ball is out of play. */
  possession: string;
}

export interface Clip extends Omit<ClipFile, 'positions'> {
  xy: Int16Array;
  duration: number;
}

export interface ClipSummary {
  id: string;
  scorer: string;
  /** Score after the goal. */
  score: string;
  fixture: string;
  minute: string;
}

/** Marks a position nobody measured, for example before a substitute comes on. */
export const MISSING = -32768;

export function decodeClip(file: ClipFile): Clip {
  if (file.version !== 1) throw new Error(`This clip uses format ${file.version}, and this page reads format 1.`);
  const raw = atob(file.positions);
  const expected = file.frameCount * (file.players.length + 1) * 2;
  if (raw.length !== expected * 2) throw new Error('The clip is incomplete: its positions do not match its frame count.');
  if (file.possession.length !== file.frameCount) throw new Error('The clip is incomplete: its possession does not match its frame count.');
  const xy = new Int16Array(expected);
  for (let i = 0; i < expected; i++) xy[i] = raw.charCodeAt(i * 2) | (raw.charCodeAt(i * 2 + 1) << 8);
  const { positions: _unused, ...rest } = file;
  return { ...rest, xy, duration: (file.frameCount - 1) / file.fps };
}

export type Point = [number, number];

/** Position in metres from the centre spot. Object 0 is the ball, then players in order. */
export function pointAt(clip: Clip, object: number, frame: number): Point | null {
  const i = (frame * (clip.players.length + 1) + object) * 2;
  if (frame < 0 || frame >= clip.frameCount || clip.xy[i] === MISSING) return null;
  return [clip.xy[i] / 100, clip.xy[i + 1] / 100];
}

/** Position at any time, blended between the two nearest frames. */
export function pointAtTime(clip: Clip, object: number, t: number): Point | null {
  const exact = Math.min(Math.max(t, 0), clip.duration) * clip.fps;
  const frame = Math.floor(exact);
  const a = pointAt(clip, object, frame);
  const b = pointAt(clip, object, Math.min(frame + 1, clip.frameCount - 1));
  if (!a || !b) return a ?? null;
  const k = exact - frame;
  return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k];
}
