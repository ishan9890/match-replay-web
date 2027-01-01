import '@fontsource-variable/sofia-sans';
import '@fontsource-variable/sofia-sans-extra-condensed';
import './style.css';
import { currentEvent, matchClock, playerTotals, possessionShare, possessionSpells, scoreAt, speedAt } from './analysis';
import { decodeClip, type Clip, type ClipFile, type ClipSummary, type Side } from './clip';
import { PitchView } from './pitch';
import { describe, isKeyEvent } from './words';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = '', className = '') => {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
};

/** Start a little early, so you see how the moment came about. */
const LEAD_IN_S = 1.5;

const canvas = $<HTMLCanvasElement>('pitch');
const pitch = new PitchView(canvas);
const seek = $<HTMLInputElement>('seek');
let clip: Clip | null = null;
let time = 0;
let playing = false;
let speed = 1;
let selected: number | null = null;
let totals: ReturnType<typeof playerTotals> | null = null;
let lastTick = 0;
let highlighted = -2;
let loading = 0;

function fail(message: string) {
  $('problem').textContent = message;
  $('problem').hidden = false;
}

async function getJson<T>(path: string): Promise<T> {
  const response = await fetch(path);
  if (!response.ok) throw new Error(`The file ${path} could not be loaded (${response.status}).`);
  return response.json();
}

function setPlaying(on: boolean) {
  if (on && clip && time >= clip.duration) time = 0;
  playing = on;
  lastTick = performance.now();
  $('play').textContent = on ? 'Pause' : 'Play';
  if (on) requestAnimationFrame(tick);
}

function tick(now: number) {
  if (!playing || !clip) return;
  time += (Math.min(now - lastTick, 250) / 1000) * speed;
  lastTick = now;
  if (time >= clip.duration) {
    time = clip.duration;
    setPlaying(false);
  }
  render();
  if (playing) requestAnimationFrame(tick);
}

function goTo(t: number) {
  if (!clip) return;
  time = Math.min(Math.max(t, 0), clip.duration);
  render();
}

const pressed = (id: string) => $(id).getAttribute('aria-pressed') === 'true';

function render() {
  if (!clip) return;
  pitch.draw(clip, { time, selected, names: pressed('names'), trails: pressed('trails') });
  const clock = matchClock(clip.clock + time, clip.half);
  $('clock').textContent = clock;
  $('score').textContent = scoreAt(clip, time).join(' : ');
  seek.value = String(time);
  seek.setAttribute('aria-valuetext', clock);
  if (selected) {
    const now = speedAt(clip, selected, time);
    const cell = document.querySelector('#player [data-now]');
    if (cell) cell.textContent = now === null ? 'Not known' : `${now.toFixed(0)} km/h`;
  }
  const index = currentEvent(clip.events, time);
  if (index !== highlighted) {
    highlighted = index;
    for (const b of document.querySelectorAll<HTMLElement>('#events button')) {
      const on = Number(b.dataset.index) === index;
      b.setAttribute('aria-current', String(on));
      // Scroll only the list. scrollIntoView would move the whole page on phones.
      if (on) {
        const list = $('events');
        const row = b.parentElement!;
        if (row.offsetTop < list.scrollTop || row.offsetTop + row.offsetHeight > list.scrollTop + list.clientHeight)
          list.scrollTop = row.offsetTop - list.clientHeight / 2;
      }
    }
  }
}

function showPlayer() {
  const box = $('player');
  box.replaceChildren();
  if (!clip) return;
  if (!selected || !totals) {
    const share = possessionShare(clip);
    box.append(el('h2', 'Follow a player'), el('p', 'Select anyone on the pitch to see their speed and distance.'));
    if (share) {
      const percent = Math.round(share.home * 100);
      box.append(el('p', `Ball in this clip: ${clip.match.home.short} ${percent}%, ${clip.match.away.short} ${100 - percent}%`));
    }
    return;
  }
  const player = clip.players[selected - 1];
  const list = el('dl');
  const stat = (name: string, value: string) => {
    const cell = el('div');
    const dd = el('dd', value);
    cell.append(el('dt', name), dd);
    list.append(cell);
    return dd;
  };
  stat('Speed now', '').dataset.now = '';
  stat('Top speed', totals.topSpeed === null ? 'Not known' : `${totals.topSpeed.toFixed(0)} km/h`);
  stat('Distance', `${totals.distance.toFixed(0)} m`);
  box.append(el('h2', player.name), el('p', `${clip.match[player.side].name}, number ${player.number}`), list);
}

function select(object: number | null) {
  selected = object;
  totals = clip && object ? playerTotals(clip, object) : null;
  showPlayer();
  render();
}

function jump(t: number) {
  goTo(t - LEAD_IN_S);
  setPlaying(true);
}

function showEvents() {
  if (!clip) return;
  const c = clip;
  const all = $<HTMLInputElement>('all').checked;
  $('events').replaceChildren(
    ...c.events.flatMap((e, index) => {
      if (!all && e.kind === 'pass') return [];
      const row = el('li');
      const button = el('button');
      const words = describe(c, e);
      button.dataset.index = String(index);
      button.style.setProperty('--side', c.match[e.side].colour);
      // A white shirt needs its dark trim to show up on the pale list, and the other way round.
      button.style.setProperty('--side-ink', c.match[e.side].ink === '#ffffff' ? c.match[e.side].colour : c.match[e.side].ink);
      button.append(el('i'), el('time', matchClock(c.clock + e.t, c.half)), el('b', words.what), el('span', words.who));
      button.addEventListener('click', () => jump(e.t));
      row.append(button);
      return [row];
    }),
  );
  let free = -Infinity;
  const width = $('ribbon').clientWidth;
  $('markers').replaceChildren(
    ...[...c.events].filter(isKeyEvent)
      // Goals claim their place first; anything that would overlap is left to the list.
      .sort((a, b) => a.t - b.t)
      .flatMap((e) => {
        const x = (e.t / c.duration) * width;
        const words = describe(c, e);
        const half = words.what.length * 4 + 8;
        const goalNear = e.kind !== 'goal' && c.events.some((g) => g.kind === 'goal' && Math.abs((g.t / c.duration) * width - x) < half + 24);
        if (x - half < free || goalNear) return [];
        free = x + half;
        const button = el('button', words.what, e.kind);
        button.style.left = `${Math.min(Math.max(x, half), width - half)}px`;
        button.title = words.who;
        button.addEventListener('click', () => jump(e.t));
        return [button];
      }),
  );
  highlighted = -2;
}

/** The ribbon: who had the ball, second by second. */
function drawSpells() {
  if (!clip) return;
  const c = clip;
  const strip = $<HTMLCanvasElement>('spells');
  strip.width = strip.clientWidth * 2;
  strip.height = strip.clientHeight * 2;
  const g = strip.getContext('2d')!;
  g.fillStyle = '#174a28';
  g.fillRect(0, 0, strip.width, strip.height);
  for (const s of possessionSpells(c)) {
    if (s.owner === '-') continue;
    const x = (s.from / c.duration) * strip.width;
    const w = ((s.to - s.from) / c.duration) * strip.width;
    g.fillStyle = c.match[s.owner === 'h' ? 'home' : 'away'].colour;
    // Each team keeps its own half of the ribbon, so colour is never the only clue.
    g.fillRect(x, s.owner === 'h' ? 0 : strip.height / 2, w, strip.height / 2);
  }
}

function layout() {
  if (!clip) return;
  pitch.resize(clip, window.innerWidth <= 640);
  drawSpells();
  showEvents();
  render();
}

function showTeam(side: Side) {
  const team = clip!.match[side];
  const swatch = el('i');
  swatch.style.background = team.colour;
  swatch.style.borderColor = team.ink;
  $(side).replaceChildren(swatch, el('span', window.innerWidth <= 640 ? team.short : team.name));
}

async function load(id: string, at = 0) {
  const request = ++loading;
  setPlaying(false);
  $('problem').hidden = true;
  try {
    const next = decodeClip(await getJson<ClipFile>(`clips/${id}.json`));
    // A slower earlier request must not replace the clip chosen last.
    if (request !== loading) return;
    clip = next;
  } catch (error) {
    if (request === loading) fail(`${error instanceof Error ? error.message : error} Choose another moment or reload the page.`);
    return;
  }
  time = Math.min(Math.max(at, 0), clip.duration);
  for (const b of document.querySelectorAll<HTMLElement>('#clips button')) {
    b.setAttribute('aria-current', String(b.dataset.id === id));
    if (b.dataset.id === id) $('clips').scrollLeft = b.offsetLeft - $('clips').offsetLeft - 16;
  }
  document.title = `${clip.title} | ${clip.match.home.name} v ${clip.match.away.name}`;
  seek.max = String(clip.duration);
  $('app').hidden = false;
  showTeam('home');
  showTeam('away');
  select(null);
  layout();
}

$('play').addEventListener('click', () => setPlaying(!playing));
$('speed').addEventListener('change', (e) => (speed = Number((e.target as HTMLSelectElement).value)));
seek.addEventListener('input', () => goTo(Number(seek.value)));
$('all').addEventListener('change', () => { showEvents(); render(); });
for (const id of ['names', 'trails'])
  $(id).addEventListener('click', () => { $(id).setAttribute('aria-pressed', String(!pressed(id))); render(); });
canvas.addEventListener('click', (e) => {
  if (!clip) return;
  const box = canvas.getBoundingClientRect();
  select(pitch.playerAt(clip, time, e.clientX - box.left, e.clientY - box.top));
});
$('share').addEventListener('click', async () => {
  if (!clip) return;
  const link = new URL(location.href);
  link.hash = `${clip.id}@${time.toFixed(1)}`;
  history.replaceState(null, '', link);
  const button = $('share');
  const label = 'Copy link to this moment';
  try {
    await navigator.clipboard.writeText(link.href);
    button.textContent = 'Link copied';
  } catch {
    button.textContent = 'Copy it from the address bar';
  }
  setTimeout(() => (button.textContent = label), 2000);
});
window.addEventListener('keydown', (e) => {
  const target = e.target as HTMLElement;
  if (!clip || e.ctrlKey || e.metaKey || e.altKey || target.closest('button, select, input')) return;
  if (e.key === ' ') setPlaying(!playing);
  else if (e.key === 'ArrowLeft') goTo(time - 5);
  else if (e.key === 'ArrowRight') goTo(time + 5);
  else return;
  e.preventDefault();
});
window.addEventListener('resize', () => { if (clip) { showTeam('home'); showTeam('away'); layout(); } });

const fromLink = () => {
  const [id, at] = location.hash.slice(1).split('@');
  return { id, at: Number(at) || 0 };
};
const index = await getJson<{ credit: string; creditUrl: string; clips: ClipSummary[] }>('clips/index.json').catch((e: Error) => {
  fail(`${e.message} Reload the page to try again.`);
  return null;
});
if (index) {
  const source = el('a', 'Bassek et al. 2025');
  source.href = index.creditUrl;
  $('credits').append(`${index.credit} `, source, '.');
  for (const c of index.clips) {
    const button = el('button', c.title);
    button.dataset.id = c.id;
    button.append(el('small', `${c.fixture}, ${c.minute}`));
    button.addEventListener('click', () => { history.replaceState(null, '', `#${c.id}`); load(c.id); });
    $('clips').append(button);
  }
  const open = () => {
    const link = fromLink();
    const known = index.clips.some((c) => c.id === link.id);
    return load(known ? link.id : index.clips[0].id, known ? link.at : 0);
  };
  window.addEventListener('hashchange', open);
  // Shirt numbers need this typeface. If it cannot load, the replay still works in a plain one.
  await document.fonts.load('700 16px "Sofia Sans Extra Condensed Variable"', '0123456789').catch(() => {});
  await open();
}
