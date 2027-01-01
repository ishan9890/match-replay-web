import { pointAt, pointAtTime, type Clip, type MatchEvent, type Point } from './clip';
import { Projection, type Camera } from './project';

export interface View {
  time: number;
  selected: number | null;
  trails: boolean;
  names: boolean;
}

const TRAIL_S = 3;
/** How long a pass or shot stays lit on the pitch. */
const EVENT_S = 1.8;
const LINE = '#c9d2ff';
const SIGNAL = '#7dffd6';
const FONT = '"Saira Variable", sans-serif';
const GOAL = { half: 3.66, height: 2.44, depth: 2 };

export class PitchView {
  private ctx: CanvasRenderingContext2D;
  private ground = document.createElement('canvas');
  private projection!: Projection;
  private dpr = 1;
  private still = window.matchMedia('(prefers-reduced-motion: reduce)');

  constructor(private canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d')!;
  }

  /** Fit the pitch to its box and draw the parts that never move once. */
  resize(clip: Clip, camera: Camera) {
    this.canvas.style.aspectRatio = String(Projection.aspect(camera, clip.pitch));
    const box = this.canvas.getBoundingClientRect();
    this.dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    this.projection = new Projection(camera, clip.pitch, { width: box.width, height: box.height });
    for (const c of [this.canvas, this.ground]) {
      c.width = Math.round(box.width * this.dpr);
      c.height = Math.round(box.height * this.dpr);
    }
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.drawGround(clip);
  }

  private radius(p: Point) {
    return Math.max(7.5, this.projection.scaleAt(p) * 1.15);
  }

  /** From the stand, players float a little above the spot they stand on. */
  private disc(p: Point): Point {
    const [x, y] = this.projection.toScreen(p);
    return this.projection.camera === 'stand' ? [x, y - this.radius(p) * 1.25] : [x, y];
  }

  /** The player nearest a click or tap, if it was close enough to mean one. */
  playerAt(clip: Clip, t: number, left: number, top: number): number | null {
    let best: number | null = null;
    let bestDistance = Infinity;
    for (let i = 1; i <= clip.players.length; i++) {
      const p = pointAtTime(clip, i, t);
      if (!p) continue;
      const [x, y] = this.disc(p);
      const d = Math.hypot(x - left, y - top);
      if (d < bestDistance && d < Math.max(22, this.radius(p) * 1.6)) {
        best = i;
        bestDistance = d;
      }
    }
    return best;
  }

  draw(clip: Clip, view: View) {
    if (!this.ground.width || !this.ground.height) return;
    const c = this.ctx;
    c.clearRect(0, 0, this.projection.size.width, this.projection.size.height);
    c.drawImage(this.ground, 0, 0, this.projection.size.width, this.projection.size.height);
    for (let i = 1; i <= clip.players.length; i++)
      if (view.trails || i === view.selected) this.drawTrail(clip, i, view.time, i === view.selected ? 1 : 0.55);
    this.drawTrail(clip, 0, view.time, 0.9);
    for (const e of clip.events) if (e.t <= view.time && view.time < e.t + EVENT_S) this.drawEvent(clip, e, view.time);
    // Far players first, so nearer ones stand in front of them.
    const order = clip.players
      .map((_, i) => ({ object: i + 1, at: pointAtTime(clip, i + 1, view.time) }))
      .filter((o): o is { object: number; at: Point } => o.at !== null)
      .sort((a, b) => Number(a.object === view.selected) - Number(b.object === view.selected) || b.at[1] - a.at[1]);
    for (const o of order) this.drawFoot(clip, o.object, o.at, view);
    for (const o of order) this.drawPlayer(clip, o.object, o.at, view);
    this.drawBall(clip, view.time);
    this.drawNames(clip, order, view);
  }

  private path(c: CanvasRenderingContext2D, points: Point[], close = false) {
    c.beginPath();
    points.forEach((p, i) => (i ? c.lineTo(...this.projection.toScreen(p)) : c.moveTo(...this.projection.toScreen(p))));
    if (close) c.closePath();
  }

  private drawGround(clip: Clip) {
    const c = this.ground.getContext('2d')!;
    c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    c.clearRect(0, 0, this.projection.size.width, this.projection.size.height);
    const L = clip.pitch.length / 2;
    const W = clip.pitch.width / 2;
    const box = (x1: number, y1: number, x2: number, y2: number): Point[] => [[x1, y1], [x2, y1], [x2, y2], [x1, y2]];
    const light = c.createLinearGradient(0, 0, 0, this.projection.size.height);
    light.addColorStop(0, '#2b2a78');
    light.addColorStop(1, '#3a38a0');
    this.path(c, box(-L, -W, L, W), true);
    c.fillStyle = light;
    c.fill();
    // Mown stripes line up with the penalty area, as groundskeepers cut them.
    const stripe = 5.5;
    c.fillStyle = 'rgba(160, 170, 255, .07)';
    for (const side of [-1, 1])
      for (let k = 0; k * stripe < L; k += 2) {
        this.path(c, box(side * (L - k * stripe), -W, side * Math.max(L - (k + 1) * stripe, 0), W), true);
        c.fill();
      }

    const circle = (centre: Point, r: number, keep: (p: Point) => boolean) => {
      const arc: Point[] = [];
      // Start at the side facing away from any cut, so the kept part is one unbroken line.
      const from = centre[0] > 0 ? 0 : 180;
      for (let a = from; a <= from + 360; a += 3) {
        const p: Point = [centre[0] + r * Math.cos((a * Math.PI) / 180), centre[1] + r * Math.sin((a * Math.PI) / 180)];
        if (keep(p)) arc.push(p);
      }
      this.path(c, arc);
      c.stroke();
    };
    const lines = () => {
      this.path(c, box(-L, -W, L, W), true);
      c.stroke();
      this.path(c, [[0, -W], [0, W]]);
      c.stroke();
      circle([0, 0], 9.15, () => true);
      for (const s of [-1, 1]) {
        for (const [depth, half] of [[16.5, 20.16], [5.5, 9.16]]) {
          this.path(c, [[s * L, -half], [s * (L - depth), -half], [s * (L - depth), half], [s * L, half]]);
          c.stroke();
        }
        circle([s * (L - 11), 0], 9.15, ([x]) => Math.abs(x) < L - 16.5);
      }
      for (const x of [0, L - 11, 11 - L]) {
        const [px, py] = this.projection.toScreen([x, 0]);
        c.beginPath();
        c.ellipse(px, py, 2.4, 2.4 * this.projection.flatten, 0, 0, 7);
        c.fill();
      }
    };
    c.strokeStyle = c.fillStyle = LINE;
    c.lineJoin = 'round';
    // Once soft and wide for the glow, once sharp on top.
    c.lineWidth = 2;
    c.globalAlpha = 0.5;
    c.shadowColor = '#8f9bff';
    c.shadowBlur = 14 * this.dpr;
    lines();
    c.shadowBlur = 0;
    c.globalAlpha = 0.95;
    c.lineWidth = 1.4;
    lines();
    for (const s of [-1, 1]) this.drawGoal(c, s * L, s);
    c.globalAlpha = 1;
  }

  private drawGoal(c: CanvasRenderingContext2D, x: number, side: number) {
    const at = (dx: number, y: number, h: number) => this.projection.toScreen([x + side * dx, y], h);
    const { half, height, depth } = GOAL;
    const stroke = (points: Point[]) => {
      c.beginPath();
      points.forEach((p, i) => (i ? c.lineTo(...p) : c.moveTo(...p)));
      c.stroke();
    };
    c.lineWidth = 1;
    stroke([at(0, -half, height), at(depth, -half, 0), at(depth, half, 0), at(0, half, height)]);
    c.lineWidth = 2.6;
    stroke([at(0, -half, 0), at(0, -half, height), at(0, half, height), at(0, half, 0)]);
  }

  private drawTrail(clip: Clip, object: number, t: number, alpha: number) {
    const c = this.ctx;
    const end = Math.floor(t * clip.fps);
    const start = Math.max(0, end - Math.round(TRAIL_S * clip.fps * (object ? 1 : 0.4)));
    c.strokeStyle = object ? glow(clip, object) : '#ffffff';
    c.lineWidth = 2.5;
    c.lineCap = 'round';
    const step = 3;
    for (let f = start; f < end; f += step) {
      const a = pointAt(clip, object, f);
      const b = pointAt(clip, object, Math.min(f + step, end));
      if (!a || !b) continue;
      c.globalAlpha = alpha * ((f - start) / Math.max(1, end - start));
      this.path(c, [a, b]);
      c.stroke();
    }
    c.globalAlpha = 1;
  }

  /** A pass lights the way from one player to the other. Shots and goals send out a ring. */
  private drawEvent(clip: Clip, e: MatchEvent, t: number) {
    const object = (id: string | null) => clip.players.findIndex((p) => p.id === id) + 1;
    const from = pointAtTime(clip, object(e.player), e.t);
    if (!from) return;
    const c = this.ctx;
    const age = (t - e.t) / EVENT_S;
    c.globalAlpha = 1 - age;
    const to = e.receiver && pointAtTime(clip, object(e.receiver), t);
    if (to) {
      const [x1, y1] = this.projection.toScreen(from);
      const [x2, y2] = this.projection.toScreen(to);
      const beam = c.createLinearGradient(x1, y1, x2, y2);
      beam.addColorStop(0, 'rgba(125, 255, 214, 0)');
      beam.addColorStop(1, SIGNAL);
      c.strokeStyle = beam;
      c.lineWidth = 3;
      c.beginPath();
      c.moveTo(x1, y1);
      c.lineTo(x2, y2);
      c.stroke();
    } else {
      const grow = this.still.matches ? 0.4 : age;
      c.strokeStyle = SIGNAL;
      c.lineWidth = 2.5;
      for (const ring of e.kind === 'goal' ? [1, 0.6, 0.25] : [1]) this.ring(from, this.radius(from) * (1.3 + grow * ring * (e.kind === 'goal' ? 11 : 2.5)));
    }
    c.globalAlpha = 1;
  }

  private ring(p: Point, r: number, fill = false) {
    const c = this.ctx;
    const [x, y] = this.projection.toScreen(p);
    c.beginPath();
    c.ellipse(x, y, r, r * this.projection.flatten, 0, 0, 7);
    if (fill) c.fill();
    else c.stroke();
  }

  private drawFoot(clip: Clip, object: number, p: Point, view: View) {
    const c = this.ctx;
    const r = this.radius(p);
    const selected = view.selected === object;
    if (this.projection.camera === 'stand') {
      c.fillStyle = glow(clip, object);
      c.globalAlpha = 0.28;
      this.ring(p, r * 1.05, true);
      c.globalAlpha = 1;
      const [x, y] = this.projection.toScreen(p);
      c.strokeStyle = glow(clip, object);
      c.lineWidth = 2;
      c.beginPath();
      c.moveTo(x, y);
      c.lineTo(...this.disc(p));
      c.stroke();
    }
    if (selected) {
      c.strokeStyle = SIGNAL;
      c.lineWidth = 2.5;
      this.ring(p, r * 1.75);
    }
  }

  private drawPlayer(clip: Clip, object: number, p: Point, view: View) {
    const c = this.ctx;
    const player = clip.players[object - 1];
    const team = clip.match[player.side];
    const [x, y] = this.disc(p);
    const r = this.radius(p);
    c.beginPath();
    c.arc(x, y, r, 0, 7);
    c.fillStyle = team.colour;
    c.fill();
    c.lineWidth = 1.6;
    c.strokeStyle = view.selected === object ? SIGNAL : team.ink;
    c.stroke();
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillStyle = team.ink;
    c.font = `700 ${r * 1.12}px ${FONT}`;
    c.fillText(String(player.number), x, y + r * 0.07);
  }

  /** Names in a crowd would cover each other, so those nearest the ball come first and the rest wait for room. */
  private drawNames(clip: Clip, order: { object: number; at: Point }[], view: View) {
    const c = this.ctx;
    const ball = pointAtTime(clip, 0, view.time) ?? [0, 0];
    const gap = (p: Point) => Math.hypot(p[0] - ball[0], p[1] - ball[1]);
    const first = (o: { object: number }) => Number(o.object === view.selected);
    const taken: [number, number, number, number][] = [];
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.lineJoin = 'round';
    for (const o of [...order].sort((a, b) => first(b) - first(a) || gap(a.at) - gap(b.at))) {
      if (!view.names && o.object !== view.selected) continue;
      const r = this.radius(o.at);
      const [x, disc] = this.disc(o.at);
      const y = this.projection.camera === 'stand' ? disc - r * 1.8 : disc + r * 1.9;
      const size = Math.max(12, r * 0.95);
      c.font = `600 ${size}px ${FONT}`;
      const name = clip.players[o.object - 1].name;
      const half = c.measureText(name).width / 2 + 2;
      const box: [number, number, number, number] = [x - half, y - size / 2, x + half, y + size / 2];
      if (taken.some((t) => box[0] < t[2] && box[2] > t[0] && box[1] < t[3] && box[3] > t[1])) continue;
      taken.push(box);
      c.lineWidth = 3.5;
      c.strokeStyle = 'rgba(22, 20, 66, .9)';
      c.strokeText(name, x, y);
      c.fillStyle = '#fff';
      c.fillText(name, x, y);
    }
  }

  private drawBall(clip: Clip, t: number) {
    const p = pointAtTime(clip, 0, t);
    if (!p) return;
    const c = this.ctx;
    const [x, y] = this.projection.toScreen(p);
    const r = Math.max(4, this.radius(p) * 0.42);
    const halo = c.createRadialGradient(x, y, r, x, y, r * 4);
    halo.addColorStop(0, 'rgba(255, 255, 255, .6)');
    halo.addColorStop(1, 'rgba(255, 255, 255, 0)');
    c.fillStyle = halo;
    c.beginPath();
    c.arc(x, y, r * 4, 0, 7);
    c.fill();
    c.beginPath();
    c.arc(x, y, r, 0, 7);
    c.fillStyle = '#fff';
    c.fill();
  }
}

/** The team colour that shows up best as light on the dark pitch. */
function glow(clip: Clip, object: number) {
  return clip.match[clip.players[object - 1].side].glow;
}
