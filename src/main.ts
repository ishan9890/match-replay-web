import '@fontsource-variable/anek-latin/wdth.css';
import './style.css';
import { currentEvent, matchClock, playerTotals, possessionShare, possessionSpells, scoreAt, speedAt } from './analysis';
import { decodeClip, type Clip, type ClipFile, type ClipSummary, type Team } from './clip';
import { PitchView } from './pitch';
import type { Camera } from './project';
import { describe, isKeyEvent, nameOf } from './words';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = '', className = '') => {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
};

/** Start a little early, so you see how the moment came about. */
const LEAD_IN_S = 1.5;
/** How long the touchline board shows the scorer after a goal. */
const GOAL_BOARD_S = 4;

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
let started = false;
let goals: ClipSummary[] = [];
let boardShows = '';

function fail(message: string) {
  $('problem').textContent = message;
  $('problem').hidden = false;
}

async function getJson<T>(path: string): Promise<T> {
  const response = await fetch(path);
  if (!response.ok) throw new Error(`The file ${path} could not be loaded (${response.status}).`);
  return response.json();
}

const atEnd = () => clip !== null && time >= clip.duration;
const nextGoal = () => goals[(goals.findIndex((g) => g.id === clip?.id) + 1) % goals.length];

function setPlaying(on: boolean) {
  if (on && atEnd()) time = 0;
  if (on) started = true;
  playing = on;
  lastTick = performance.now();
  $('play').classList.toggle('on', on);
  $('play').setAttribute('aria-label', on ? 'Pause' : 'Play');
  showPrompt();
  if (on) requestAnimationFrame(tick);
}

/** One clear next step on the pitch: start this goal, or go on to the next one. */
function showPrompt() {
  const finished = atEnd() && !playing;
  $('prompt').hidden = !clip || playing || (started && !finished);
  $('again').hidden = !finished;
  if (clip) $('start').textContent = finished ? `Next goal: ${nextGoal().scorer}` : 'Watch the goal';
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
  started = true;
  showPrompt();
  render();
}

const pressed = (id: string) => $(id).getAttribute('aria-pressed') === 'true';

function render() {
  if (!clip) return;
  pitch.draw(clip, { time, selected, names: pressed('names'), trails: pressed('trails') });
  const clock = matchClock(clip.clock + time, clip.half);
  $('clock').textContent = clock;
  $('score').textContent = scoreAt(clip, time).join(' : ');
  showBoard();
  seek.value = String(time);
  seek.setAttribute('aria-valuetext', clock);
  if (selected) {
    const now = speedAt(clip, selected, time);
    const cell = document.querySelector('#player [data-now]');
    if (cell) cell.textContent = now === null ? '–' : now.toFixed(0);
    const x = String((time / clip.duration) * 100);
    const mark = document.querySelector('#player line');
    mark?.setAttribute('x1', x);
    mark?.setAttribute('x2', x);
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
  $<HTMLSelectElement>('follow').value = String(selected ?? '');
  if (!clip || !selected || !totals) return;
  const c = clip;
  const player = c.players[selected - 1];
  const now = el('div', '', 'now');
  const number = el('span');
  number.dataset.now = '';
  now.append(number, el('small', ' km/h now'));
  const fastest = totals.topSpeed === null ? 'Top speed not known' : `Top speed ${totals.topSpeed.toFixed(0)} km/h`;
  box.append(
    el('p', `${c.match[player.side].name}, number ${player.number}`),
    now,
    speedGraph(c, selected),
    el('p', `${fastest}, ${totals.distance.toFixed(0)} m covered in this clip`),
  );
}

/** Speed through the clip. Gaps stay gaps, because a missing speed is not zero. */
function speedGraph(c: Clip, object: number): SVGSVGElement {
  const make = (tag: string, attributes: Record<string, string>) => {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
    return node;
  };
  const svg = make('svg', { viewBox: '0 0 100 36', preserveAspectRatio: 'none', role: 'img', 'aria-label': 'Speed through the clip' }) as SVGSVGElement;
  let d = '';
  let joined = false;
  for (let t = 0; t <= c.duration; t += 0.2) {
    const v = speedAt(c, object, t);
    if (v !== null) d += `${joined ? 'L' : 'M'}${((t / c.duration) * 100).toFixed(2)} ${(36 - Math.min(v, 36)).toFixed(1)}`;
    joined = v !== null;
  }
  svg.append(make('path', { d }), make('line', { y1: '0', y2: '36', x1: '0', x2: '0' }));
  return svg;
}

function select(object: number | null) {
  selected = object;
  totals = clip && object ? playerTotals(clip, object) : null;
  showPlayer();
  // The panel above the list changed height, so bring the current row back into view.
  highlighted = -2;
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
      button.className = e.kind;
      // The same numbered disc as on the pitch, so the list and the picture match.
      const disc = el('i', String(c.players.find((p) => p.id === e.player)?.number ?? ''));
      paint(disc, c.match[e.side]);
      button.append(disc, el('b', words.what), el('time', matchClock(c.clock + e.t, c.half)), el('span', words.who));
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
  g.fillStyle = '#8fc3dc';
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
  const phone = window.innerWidth <= 640;
  // On a phone the view from the stand is too small to read, so it is not offered.
  $('above').hidden = phone;
  const camera: Camera = phone ? 'upright' : pressed('above') ? 'top' : 'stand';
  pitch.resize(clip, camera);
  drawSpells();
  showEvents();
  render();
}

function paint(node: HTMLElement, team: Team) {
  node.style.setProperty('--team', team.colour);
  node.style.setProperty('--on-team', team.ink);
}

/** The board along the touchline: both teams, and for a moment after a goal, who scored it. */
function showBoard() {
  if (!clip) return;
  const c = clip;
  const goal = c.events.find((e) => e.kind === 'goal' && e.t <= time && time < e.t + GOAL_BOARD_S);
  const short = window.innerWidth <= 1000;
  const shows = `${c.id} ${goal?.t} ${short}`;
  if (shows === boardShows) return;
  boardShows = shows;
  for (const side of ['home', 'away'] as const) {
    const team = c.match[goal?.side ?? side];
    const name = short ? team.short : team.name;
    const text = !goal ? name : side === 'home' ? 'Goal' : (nameOf(c, goal.player) ?? name);
    paint($(side), team);
    $(side).replaceChildren(el('span', text));
  }
}

/** Whose half of the ribbon is whose, and how much of the ball each team had. */
function showKey() {
  const share = clip && possessionShare(clip);
  $('key').hidden = !share;
  if (!clip || !share) return;
  const percent = Math.round(share.home * 100);
  $('key').replaceChildren(
    el('span', `${clip.match.home.short} ${percent}% of the ball`),
    el('span', `${clip.match.away.short} ${100 - percent}% of the ball`),
  );
}

function listPlayers() {
  if (!clip) return;
  const c = clip;
  $('follow').replaceChildren(
    new Option('Choose a player', ''),
    ...(['home', 'away'] as const).map((side) => {
      const group = el('optgroup');
      group.label = c.match[side].name;
      c.players.forEach((p, i) => p.side === side && group.append(new Option(`${p.number} ${p.name}`, String(i + 1))));
      return group;
    }),
  );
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
  // A link to an exact moment should show that moment, not a button on top of it.
  started = time > 0;
  for (const b of document.querySelectorAll<HTMLElement>('#list button')) {
    b.setAttribute('aria-current', String(b.dataset.id === id));
    if (b.dataset.id === id) $('list').scrollLeft = b.offsetLeft - $('list').offsetLeft - 16;
  }
  document.title = `${clip.title} | ${clip.match.home.name} v ${clip.match.away.name}`;
  seek.max = String(clip.duration);
  for (const part of document.querySelectorAll<HTMLElement>('main, aside')) part.hidden = false;
  showKey();
  listPlayers();
  selected = null;
  layout();
  select(null);
  showPrompt();
}

$('play').addEventListener('click', () => setPlaying(!playing));
$('back').addEventListener('click', () => goTo(time - 5));
$('forward').addEventListener('click', () => goTo(time + 5));
$('start').addEventListener('click', () => (atEnd() ? open(nextGoal().id, true) : setPlaying(true)));
$('again').addEventListener('click', () => setPlaying(true));
$('speed').addEventListener('change', (e) => (speed = Number((e.target as HTMLInputElement).value)));
seek.addEventListener('input', () => goTo(Number(seek.value)));
$('follow').addEventListener('change', (e) => select(Number((e.target as HTMLSelectElement).value) || null));
$('all').addEventListener('change', () => { showEvents(); render(); });
for (const id of ['names', 'trails', 'above'])
  $(id).addEventListener('click', () => {
    $(id).setAttribute('aria-pressed', String(!pressed(id)));
    if (id === 'above') layout();
    else render();
  });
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
  if (!clip || e.ctrlKey || e.metaKey || e.altKey || target.closest('input, select') || (e.key === ' ' && target.closest('button'))) return;
  if (e.key === ' ') setPlaying(!playing);
  else if (e.key === 'ArrowLeft') goTo(time - 5);
  else if (e.key === 'ArrowRight') goTo(time + 5);
  else return;
  e.preventDefault();
});
window.addEventListener('resize', () => { if (clip) layout(); });

/** Open a goal chosen on the page, and keep the address in step so it can be shared. */
async function open(id: string, play = false) {
  history.replaceState(null, '', `#${id}`);
  await load(id);
  if (play && clip?.id === id) setPlaying(true);
}

let first = '';

function openFromLink() {
  const [id, at] = location.hash.slice(1).split('@');
  const known = goals.some((g) => g.id === id);
  return load(known ? id : first, known ? Number(at) || 0 : 0);
}

const index = await getJson<{ credit: string; creditUrl: string; clips: ClipSummary[] }>('clips/index.json').catch((e: Error) => {
  fail(`${e.message} Reload the page to try again.`);
  return null;
});
if (index) {
  first = index.clips[0].id;
  // Each match reads left to right in the order its goals were scored.
  const fixtures = [...new Set(index.clips.map((g) => g.fixture))];
  goals = fixtures.flatMap((f) => index.clips.filter((g) => g.fixture === f).sort((a, b) => parseInt(a.minute) - parseInt(b.minute)));
  const source = el('a', 'Bassek et al. 2025');
  source.href = index.creditUrl;
  $('credits').append(`${index.credit} `, source, '.');
  for (const fixture of fixtures) {
    const group = el('section');
    const row = el('div');
    group.append(el('h2', fixture), row);
    for (const goal of goals.filter((g) => g.fixture === fixture)) {
      const button = el('button');
      button.dataset.id = goal.id;
      button.append(el('b', goal.scorer), el('span', `${goal.minute}′`), el('span', goal.score));
      button.addEventListener('click', () => open(goal.id, true));
      row.append(button);
    }
    $('list').append(group);
  }
  window.addEventListener('hashchange', openFromLink);
  // The pitch is a drawing, so it needs the typeface ready. Without it, the replay still works in a plain one.
  await document.fonts.load('700 16px "Anek Latin Variable"', '0123456789').catch(() => {});
  await openFromLink();
}
