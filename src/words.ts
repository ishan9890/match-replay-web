import type { Clip, MatchEvent } from './clip';

const LABELS: Record<MatchEvent['kind'], string> = {
  pass: 'Pass',
  shot: 'Shot',
  goal: 'Goal',
  tackle: 'Tackle won',
  foul: 'Foul',
  corner: 'Corner',
  throw: 'Throw-in',
  freekick: 'Free kick',
  goalkick: 'Goal kick',
  kickoff: 'Kick-off',
  penalty: 'Penalty',
};

export const isKeyEvent = (e: MatchEvent) => e.kind !== 'pass' && e.kind !== 'throw' && e.kind !== 'tackle';

export const nameOf = (clip: Clip, id: string | null) => clip.players.find((p) => p.id === id)?.name ?? null;

/** What happened, in words a fan would use. */
export function describe(clip: Clip, e: MatchEvent): { what: string; who: string } {
  const from = nameOf(clip, e.player) ?? clip.match[e.side].name;
  const to = nameOf(clip, e.receiver);
  if (e.kind === 'pass' && e.success === false) return { what: 'Pass lost', who: from };
  return { what: LABELS[e.kind], who: to && e.kind !== 'goal' && e.kind !== 'foul' ? `${from} to ${to}` : from };
}
