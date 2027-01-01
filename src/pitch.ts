import { pointAt, pointAtTime, type Clip, type MatchEvent, type Point } from './clip';

export interface View {
  time: number;
  selected: number | null;
  trails: boolean;
  names: boolean;
}

const MARGIN_M = 3.5;
const TRAIL_S = 3;
/** How long a pass or shot stays drawn on the pitch. */
const EVENT_S = 1.6;
const CHALK = '#f3f7ee';

export class PitchView {
  private ctx: CanvasRenderingContext2D;
  private scale = 1;
  private upright = false;
  private width = 0;
  private height = 0;

  constructor(private canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d')!;
  }

  /** Fit the pitch to its box. Narrow screens get an upright pitch so players stay readable. */
  resize(clip: Clip, upright: boolean) {
    const long = clip.pitch.length + MARGIN_M * 2;
    const short = clip.pitch.width + MARGIN_M * 2;
    this.upright = upright;
    this.canvas.style.aspectRatio = upright ? `${short} / ${long}` : `${long} / ${short}`;
    const box = this.canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    this.width = box.width;
    this.height = box.height;
    this.canvas.width = Math.round(box.width * dpr);
    this.canvas.height = Math.round(box.height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.scale = Math.min(box.width / (upright ? short : long), box.height / (upright ? long : short));
  }

  private px([x, y]: Point): Point {
    const [across, down] = this.upright ? [-y, -x] : [x, -y];
    return [this.width / 2 + across * this.scale, this.height / 2 + down * this.scale];
  }

  private get dot() {
    return Math.max(7, this.scale * 1.15);
  }

  /** The player nearest a click or tap, if it was close enough to mean one. */
  playerAt(clip: Clip, t: number, left: number, top: number): number | null {
    let best: number | null = null;
    let bestDistance = Math.max(22, this.dot * 1.6);
    for (let i = 1; i <= clip.players.length; i++) {
      const p = pointAtTime(clip, i, t);
      if (!p) continue;
      const [x, y] = this.px(p);
      const d = Math.hypot(x - left, y - top);
      if (d < bestDistance) {
        best = i;
        bestDistance = d;
      }
    }
    return best;
  }

  draw(clip: Clip, view: View) {
    this.drawGrass(clip);
    if (view.trails) for (let i = 1; i <= clip.players.length; i++) this.drawTrail(clip, i, view.time, 0.4);
    if (view.selected && !view.trails) this.drawTrail(clip, view.selected, view.time, 0.8);
    this.drawTrail(clip, 0, view.time, 0.75);
    for (const e of clip.events) if (e.t <= view.time && view.time < e.t + EVENT_S) this.drawEvent(clip, e, view.time);
    for (let i = 1; i <= clip.players.length; i++) if (i !== view.selected) this.drawPlayer(clip, i, view);
    if (view.selected) this.drawPlayer(clip, view.selected, view);
    this.drawBall(clip, view.time);
  }

  private line(points: Point[], close = false) {
    const c = this.ctx;
    c.beginPath();
    points.forEach((p, i) => {
      const [x, y] = this.px(p);
      if (i) c.lineTo(x, y);
      else c.moveTo(x, y);
    });
    if (close) c.closePath();
  }

  private drawGrass(clip: Clip) {
    const c = this.ctx;
    const { length, width } = clip.pitch;
    const L = length / 2;
    const W = width / 2;
    c.fillStyle = '#2f7d46';
    c.fillRect(0, 0, this.width, this.height);
    // Mown stripes line up with the penalty area, as groundskeepers cut them.
    const stripe = 5.5;
    c.fillStyle = '#35874d';
    for (let side of [-1, 1]) {
      for (let k = 0; k * stripe < L; k += 2) {
        const from = side * (L - k * stripe);
        const to = side * Math.max(L - (k + 1) * stripe, 0);
        this.line([[from, -W], [to, -W], [to, W], [from, W]], true);
        c.fill();
      }
    }
    c.strokeStyle = CHALK;
    c.globalAlpha = 0.85;
    c.lineWidth = Math.max(1.2, this.scale * 0.12);
    const rect = (x1: number, y1: number, x2: number, y2: number) => {
      this.line([[x1, y1], [x2, y1], [x2, y2], [x1, y2]], true);
      c.stroke();
    };
    const arc = (centre: Point, r: number, keep: (p: Point) => boolean) => {
      const points: Point[] = [];
      for (let a = 0; a <= 360; a += 3) {
        const p: Point = [centre[0] + r * Math.cos((a * Math.PI) / 180), centre[1] + r * Math.sin((a * Math.PI) / 180)];
        points.push(p);
      }
      c.beginPath();
      let drawing = false;
      for (const p of points) {
        if (!keep(p)) { drawing = false; continue; }
        const [x, y] = this.px(p);
        if (drawing) c.lineTo(x, y);
        else c.moveTo(x, y);
        drawing = true;
      }
      c.stroke();
    };
    rect(-L, -W, L, W);
    this.line([[0, -W], [0, W]]);
    c.stroke();
    arc([0, 0], 9.15, () => true);
    c.fillStyle = CHALK;
    const spot = (p: Point) => {
      const [x, y] = this.px(p);
      c.beginPath();
      c.arc(x, y, Math.max(1.5, this.scale * 0.22), 0, 7);
      c.fill();
    };
    spot([0, 0]);
    for (const s of [-1, 1]) {
      rect(s * L, -20.16, s * (L - 16.5), 20.16);
      rect(s * L, -9.16, s * (L - 5.5), 9.16);
      rect(s * L, -3.66, s * (L + 2), 3.66);
      spot([s * (L - 11), 0]);
      arc([s * (L - 11), 0], 9.15, ([x]) => Math.abs(x) < L - 16.5);
    }
    c.globalAlpha = 1;
  }

  private drawTrail(clip: Clip, object: number, t: number, alpha: number) {
    const c = this.ctx;
    const end = Math.floor(t * clip.fps);
    const start = Math.max(0, end - Math.round(TRAIL_S * clip.fps * (object ? 1 : 0.4)));
    c.strokeStyle = object ? clip.match[clip.players[object - 1].side].colour : '#ffffff';
    c.lineWidth = object ? 2 : 2.5;
    c.lineCap = 'round';
    const step = 3;
    for (let f = start; f < end; f += step) {
      const a = pointAt(clip, object, f);
      const b = pointAt(clip, object, Math.min(f + step, end));
      if (!a || !b) continue;
      c.globalAlpha = alpha * ((f - start) / Math.max(1, end - start));
      this.line([a, b]);
      c.stroke();
    }
    c.globalAlpha = 1;
  }

  private drawEvent(clip: Clip, e: MatchEvent, t: number) {
    const object = e.player ? clip.players.findIndex((p) => p.id === e.player) + 1 : 0;
    const at = pointAtTime(clip, object, e.t);
    if (!at) return;
    const c = this.ctx;
    const fade = 1 - (t - e.t) / EVENT_S;
    const [x, y] = this.px(at);
    c.globalAlpha = fade;
    c.strokeStyle = CHALK;
    c.lineWidth = 2;
    c.beginPath();
    c.arc(x, y, this.dot * (1.3 + (1 - fade) * (e.kind === 'goal' ? 4 : 1.5)), 0, 7);
    c.stroke();
    c.globalAlpha = 1;
  }

  private drawPlayer(clip: Clip, object: number, view: View) {
    const p = pointAtTime(clip, object, view.time);
    if (!p) return;
    const c = this.ctx;
    const player = clip.players[object - 1];
    const team = clip.match[player.side];
    const [x, y] = this.px(p);
    const r = this.dot;
    if (view.selected === object) {
      c.beginPath();
      c.arc(x, y, r + 5, 0, 7);
      c.strokeStyle = '#ffd84a';
      c.lineWidth = 3;
      c.stroke();
    }
    c.beginPath();
    c.arc(x, y, r, 0, 7);
    c.fillStyle = team.colour;
    c.fill();
    c.lineWidth = 1.5;
    c.strokeStyle = player.keeper ? '#ffd84a' : team.ink;
    c.stroke();
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillStyle = team.ink;
    c.font = `700 ${r * 1.35}px "Sofia Sans Extra Condensed Variable", sans-serif`;
    c.fillText(String(player.number), x, y + r * 0.08);
    if (view.names || view.selected === object) {
      c.font = `600 ${Math.max(12, r * 1.15)}px "Sofia Sans Extra Condensed Variable", sans-serif`;
      c.lineWidth = 3;
      c.strokeStyle = 'rgba(18, 54, 30, .85)';
      c.lineJoin = 'round';
      c.strokeText(player.name, x, y + r * 2);
      c.fillStyle = '#fff';
      c.fillText(player.name, x, y + r * 2);
    }
  }

  private drawBall(clip: Clip, t: number) {
    const p = pointAtTime(clip, 0, t);
    if (!p) return;
    const c = this.ctx;
    const [x, y] = this.px(p);
    c.beginPath();
    c.arc(x, y, Math.max(3.5, this.dot * 0.45), 0, 7);
    c.fillStyle = '#fff';
    c.fill();
    c.lineWidth = 1.5;
    c.strokeStyle = '#10241a';
    c.stroke();
  }
}
