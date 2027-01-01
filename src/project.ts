import type { Point } from './clip';

/** How the pitch is looked at: across it from the stand, straight down, or upright on a phone. */
export type Camera = 'stand' | 'top' | 'upright';

/** Metres of grass kept around the lines. */
export const MARGIN_M = 3.5;
/** Distance of the camera from the centre spot. Nearer means a stronger sense of depth. */
const CAMERA_M = 170;
/** How much the pitch is flattened by looking along it instead of down at it. */
const LEAN = 0.98;
/** How much of a real height shows on screen, for goals and players. */
const RISE = 0.75;

/** Room above the far touchline, so raised players are not cut off. */
const HEADROOM_M = 5;

export interface Size {
  width: number;
  height: number;
}

/** Turns places on the pitch into places on the screen. */
export class Projection {
  private scale: number;
  private top: number;

  constructor(readonly camera: Camera, pitch: { length: number; width: number }, readonly size: Size) {
    const L = pitch.length / 2 + MARGIN_M;
    const W = pitch.width / 2 + MARGIN_M;
    if (camera === 'stand') {
      const near = CAMERA_M / (CAMERA_M - W);
      const far = CAMERA_M / (CAMERA_M + W);
      this.scale = size.width / (2 * L * near);
      this.top = HEADROOM_M * far * this.scale + W * far * LEAN * this.scale;
    } else {
      this.scale = size.width / (2 * (camera === 'top' ? L : W));
      this.top = size.height / 2;
    }
  }

  /** Width divided by height of the whole picture. */
  static aspect(camera: Camera, pitch: { length: number; width: number }): number {
    const L = pitch.length / 2 + MARGIN_M;
    const W = pitch.width / 2 + MARGIN_M;
    if (camera === 'top') return L / W;
    if (camera === 'upright') return W / L;
    const near = CAMERA_M / (CAMERA_M - W);
    const far = CAMERA_M / (CAMERA_M + W);
    return (2 * L * near) / (HEADROOM_M * far + W * far * LEAN + W * near * LEAN);
  }

  /** Pixels per metre at a place. Things nearer the camera are larger. */
  scaleAt([, y]: Point): number {
    return this.camera === 'stand' ? (this.scale * CAMERA_M) / (CAMERA_M + y) : this.scale;
  }

  /** Screen place of a point, optionally some metres above the grass. */
  toScreen(p: Point, height = 0): Point {
    const [x, y] = p;
    if (this.camera === 'upright') return [this.size.width / 2 - y * this.scale, this.top - x * this.scale];
    if (this.camera === 'top') return [this.size.width / 2 + x * this.scale, this.top - y * this.scale];
    const s = this.scaleAt(p);
    return [this.size.width / 2 + x * s, this.top - y * s * LEAN - height * s * RISE];
  }

  /** Height of a circle on the grass compared with its width. */
  get flatten(): number {
    return this.camera === 'stand' ? LEAN : 1;
  }
}
