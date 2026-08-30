/**
 * The eye sprites, baked on a canvas.
 *
 * Split out of eyes.ts the way nebula-texture.ts is split out of nebula.ts: the
 * drawing is the whole look and it is worth reading on its own, while the layer
 * that places these in the sky cares about nothing but the finished frames.
 *
 * Everything is drawn inside a heavy `shadowBlur` rather than built as geometry.
 * In the source art no stroke is ever bare -- each one sits in a wide blue halo
 * three or four times its own width -- and a canvas shadow, laid down over
 * several passes, gets there in one step where geometry would need a whole
 * second glow pass to approximate it.
 *
 * Each variant bakes twice, open and shut. The shut frame moves the lower lid
 * only: the crown is rooted on the upper lid, which does not move, so the spikes
 * hold still through a blink instead of being dragged around with the eye.
 */

import * as THREE from "three";

/** Mid-blue body, bright inner rim, and the halo everything is drawn inside. */
const BODY = "#3d82ea";
const CORE = "#93c8ff";
const GLOW = "rgba(62,132,255,0.95)";
const CORE_GLOW = "rgba(150,205,255,0.8)";
const CREASE = "rgba(160,208,255,0.72)";

/**
 * Where the eye's centre sits in its sprite box. Nudged below the middle: the
 * crown eats the space above, so an eye centred in the box hangs its spikes over
 * the edge. The slit layer has to know this too, which is why it is shared.
 */
const CENTRE_Y = 0.57;

const bez = (a: number, b: number, c: number, t: number) =>
  (1 - t) * (1 - t) * a + 2 * (1 - t) * t * b + t * t * c;
const bezD = (a: number, b: number, c: number, t: number) =>
  2 * (1 - t) * (b - a) + 2 * t * (c - b);

/**
 * Deterministic jitter. The spikes have to be uneven to read as grown rather
 * than stamped, but the open and shut frames of a variant must agree on them
 * exactly, so this cannot come from Math.random.
 */
const hash = (i: number, seed: number) => {
  const s = Math.sin(i * 127.1 + seed * 311.7) * 43758.5453;
  return s - Math.floor(s);
};

export interface EyeSpec {
  /** Half-width, centre to corner, as a fraction of the sprite box. */
  halfWidth: number;
  /** Bulge of each lid away from the corner line, same units. */
  lidTop: number;
  lidBot: number;
  /** Lash spikes crowning the upper lid, and the longest one's reach. */
  crown: number;
  crownLen: number;
  /** Lashes hanging off the lower lid. Most variants have none. */
  lower: number;
  lowerLen: number;
  /** Barbs shot out sideways from the two corners. 0 leaves the corners clean. */
  cornerLen: number;
  /** Half-width of the slit, as a fraction of the eye's half-width. */
  pupil: number;
  seed: number;
}

/**
 * Eight cuts of the same eye. The count matters more now that a skyful is
 * visible at once: with only a few, the repeat is legible however the instances
 * are rolled and scaled. Each one changes silhouette, not just proportion --
 * spike count, spike length and lid curvature all move together.
 */
export const EYE_SPECS: EyeSpec[] = [
  // The plain one: a broad eye under a five-point crown.
  { halfWidth: 0.36, lidTop: 0.185, lidBot: 0.155, crown: 5, crownLen: 0.23, lower: 0, lowerLen: 0, cornerLen: 0.03, pupil: 0.34, seed: 1 },
  // Wide and flat, with four long spikes -- the most dramatic of the set.
  { halfWidth: 0.41, lidTop: 0.15, lidBot: 0.12, crown: 4, crownLen: 0.32, lower: 0, lowerLen: 0, cornerLen: 0.045, pupil: 0.31, seed: 7 },
  // A dense, short crown. Reads as a halo rather than as spikes at distance.
  { halfWidth: 0.33, lidTop: 0.215, lidBot: 0.185, crown: 8, crownLen: 0.155, lower: 0, lowerLen: 0, cornerLen: 0.02, pupil: 0.38, seed: 13 },
  // Lashes top and bottom, which reads as fully open -- a stare.
  { halfWidth: 0.35, lidTop: 0.18, lidBot: 0.175, crown: 5, crownLen: 0.24, lower: 3, lowerLen: 0.13, cornerLen: 0.03, pupil: 0.35, seed: 23 },
  // Narrow and tall, spikes long enough to double the sprite's height.
  { halfWidth: 0.29, lidTop: 0.225, lidBot: 0.2, crown: 4, crownLen: 0.29, lower: 0, lowerLen: 0, cornerLen: 0.05, pupil: 0.41, seed: 31 },
  // Ringed all the way round: the closest thing here to a sun.
  { halfWidth: 0.32, lidTop: 0.19, lidBot: 0.185, crown: 6, crownLen: 0.21, lower: 5, lowerLen: 0.16, cornerLen: 0.05, pupil: 0.36, seed: 41 },
  // A wide squint under a heavy, uneven crown.
  { halfWidth: 0.42, lidTop: 0.115, lidBot: 0.1, crown: 6, crownLen: 0.26, lower: 0, lowerLen: 0, cornerLen: 0.04, pupil: 0.28, seed: 53 },
  // Small crown, big slit -- the least ornamented, so a crowd has somewhere to rest.
  { halfWidth: 0.38, lidTop: 0.2, lidBot: 0.17, crown: 3, crownLen: 0.19, lower: 0, lowerLen: 0, cornerLen: 0.025, pupil: 0.44, seed: 67 },
];

function fillPath(
  ctx: CanvasRenderingContext2D,
  path: () => void,
  color: string,
  glow: string,
  blur: number,
  passes: number,
) {
  ctx.fillStyle = color;
  ctx.shadowColor = glow;
  ctx.shadowBlur = blur;
  // Repeated because one shadow pass is far too weak for this look; each pass
  // lays its halo on top of the last.
  for (let p = 0; p < passes; p++) {
    ctx.beginPath();
    path();
    ctx.fill();
  }
  ctx.shadowBlur = 0;
}

function strokePath(
  ctx: CanvasRenderingContext2D,
  path: () => void,
  color: string,
  width: number,
  glow: string,
  blur: number,
  passes: number,
) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.shadowColor = glow;
  ctx.shadowBlur = blur;
  for (let p = 0; p < passes; p++) {
    ctx.beginPath();
    path();
    ctx.stroke();
  }
  ctx.shadowBlur = 0;
}

/**
 * Half-extents of the slit within its own sprite, leaving the rest of the box
 * as room for the halo. Private: callers get scale factors out of
 * pupilPlacement instead, so nothing outside this file has to know how the lens
 * happens to sit in its texture.
 */
const LENS_HX = 0.3;
const LENS_HY = 0.4;

/**
 * The slit, baked once and shared by every variant.
 *
 * It is a separate sprite for one reason: a slit baked into the eye cannot look
 * anywhere. Drawn on its own quad it can be offset within the lids, which is
 * what lets an eye track, glance and settle rather than stare fixedly ahead. One
 * generic lens covers all eight variants because the differences between their
 * slits are pure proportion, and proportion is a non-uniform scale on the quad.
 */
export function bakePupilSprite(size: number): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.setTransform(size, 0, 0, size, 0, 0);
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    const lens = () => {
      ctx.moveTo(0.5, 0.5 - LENS_HY);
      ctx.quadraticCurveTo(0.5 + 2 * LENS_HX, 0.5, 0.5, 0.5 + LENS_HY);
      ctx.quadraticCurveTo(0.5 - 2 * LENS_HX, 0.5, 0.5, 0.5 - LENS_HY);
      ctx.closePath();
    };
    fillPath(ctx, lens, BODY, GLOW, size * 0.055, 2);
    strokePath(ctx, lens, CORE, 0.018, CORE_GLOW, size * 0.018, 1);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Where a variant's slit sits, how big it is, and how far it may travel. */
export interface PupilPlacement {
  /** The eye's centre relative to the sprite's, in quad units with +y up. */
  offsetY: number;
  /** Multiply by the sprite's world size to get the slit quad's own size. */
  scaleX: number;
  scaleY: number;
  /** Furthest the slit may stray from centre before it breaches a lid. */
  rangeX: number;
  rangeY: number;
}

/**
 * Works out the slit's geometry for one variant.
 *
 * The travel limits are the interesting part. Sideways there is plenty of room,
 * but the lids close in toward the corners, so the limit is set well inside the
 * eye's half-width -- far enough that a glance is unmistakable, near enough that
 * the slit never pokes through a lid, which no amount of alpha would hide.
 * Vertically the art gives almost nothing away: the slit fills the lids by
 * design, so it is shortened a little to buy any travel at all, and what is left
 * is a few percent. That asymmetry is correct rather than a compromise -- eyes
 * dart side to side far more than up and down.
 */
export function pupilPlacement(spec: EyeSpec): PupilPlacement {
  const halfW = spec.halfWidth * spec.pupil;
  const lid = Math.min(spec.lidTop, spec.lidBot);
  const halfH = lid * 0.86;
  return {
    offsetY: 0.5 - CENTRE_Y,
    scaleX: halfW / LENS_HX,
    scaleY: halfH / LENS_HY,
    rangeX: (spec.halfWidth - halfW) * 0.5,
    rangeY: Math.max(0, lid - halfH) * 0.6,
  };
}

/** A quadratic arc, with the tangent and outward normal needed to root spikes on it. */
interface Arc {
  x(t: number): number;
  y(t: number): number;
  /** Unit tangent, in the arc's own direction of travel. */
  tx(t: number): number;
  ty(t: number): number;
  /** Unit normal, pointing away from the eye. */
  nx(t: number): number;
  ny(t: number): number;
}

const arcOf = (
  x0: number, y0: number,
  x1: number, y1: number,
  x2: number, y2: number,
): Arc => {
  const len = (t: number) =>
    Math.hypot(bezD(x0, x1, x2, t), bezD(y0, y1, y2, t)) || 1;
  return {
    x: (t) => bez(x0, x1, x2, t),
    y: (t) => bez(y0, y1, y2, t),
    tx: (t) => bezD(x0, x1, x2, t) / len(t),
    ty: (t) => bezD(y0, y1, y2, t) / len(t),
    // Rotating the tangent the same way for both lids sends the normal outward
    // on each, because the two arcs are wound in opposite directions.
    nx: (t) => bezD(y0, y1, y2, t) / len(t),
    ny: (t) => -bezD(x0, x1, x2, t) / len(t),
  };
};

/** Draws one eye into a context already scaled so the sprite box is 0..1. */
function drawEye(ctx: CanvasRenderingContext2D, size: number, spec: EyeSpec, shut: boolean) {
  ctx.lineJoin = "round";
  ctx.lineCap = "round";

  const cx = 0.5;
  const cy = CENTRE_Y;
  const hw = spec.halfWidth;
  const top = spec.lidTop;
  // A shut lower lid overshoots the corner line upward, leaving a thin sliver
  // rather than a bare stroke. The sliver keeps the corners sharp, which a line
  // drawn straight across the eye loses.
  const bot = shut ? -top * 0.66 : spec.lidBot;

  const upper = arcOf(cx - hw, cy, cx, cy - 2 * top, cx + hw, cy);
  // Wound right-to-left so it closes the outline, and so its outward normal
  // comes out pointing down.
  const lower = arcOf(cx + hw, cy, cx, cy + 2 * bot, cx - hw, cy);

  const eyePath = () => {
    ctx.moveTo(cx - hw, cy);
    ctx.quadraticCurveTo(cx, cy - 2 * top, cx + hw, cy);
    ctx.quadraticCurveTo(cx, cy + 2 * bot, cx - hw, cy);
    ctx.closePath();
  };

  /**
   * A row of lashes rooted along one lid. The edges are quadratics bowed back
   * toward the root rather than straight lines, which is what makes a spike
   * read as a thorn instead of as a triangle sitting on an eye.
   */
  const lashes = (arc: Arc, count: number, reach: number, seed: number, close: boolean) => {
    if (count <= 0 || reach <= 0) return;
    // Kept off the corners: a spike rooted exactly at a corner has no lid under
    // it and reads as a stray shard.
    const from = 0.13;
    const to = 0.87;
    // Broad bases. Most of the crowd is small on screen, and a lash drawn as a
    // hairline is the first thing to disappear at distance.
    const half = ((to - from) / count) * 0.53;

    for (let i = 0; i < count; i++) {
      const t = from + ((i + 0.5) / count) * (to - from);
      const ax = arc.x(t - half);
      const ay = arc.y(t - half);
      const bx = arc.x(t + half);
      const by = arc.y(t + half);
      const mx = arc.x(t);
      const my = arc.y(t);

      // Longest at the middle of the lid, shortest at the corners, with a shove
      // of jitter so no two neighbours match.
      const taper = 0.42 + 0.58 * Math.sin(Math.PI * t);
      const out = reach * taper * (0.76 + 0.48 * hash(i, seed));
      // Tips fan away from the centre of the lid, so the crown splays instead
      // of standing to attention.
      const fan = (t - 0.5) * reach * 0.95;
      const px = mx + arc.nx(t) * out + arc.tx(t) * fan;
      const py = my + arc.ny(t) * out + arc.ty(t) * fan;

      // Pulling each control point back toward the root hollows the spike's
      // edges so it tapers to a point. Kept shallow: bowed much harder it thins
      // into a needle, which is elegant up close and invisible far away.
      const bow = 0.17;
      ctx.moveTo(ax, ay);
      ctx.quadraticCurveTo(ax + (mx - ax) * bow, ay + (my - ay) * bow, px, py);
      ctx.quadraticCurveTo(bx + (mx - bx) * bow, by + (my - by) * bow, bx, by);
      // Closed for the fill, left open for the rim. The base chord runs along
      // the lid, so stroking it saws a row of teeth across the eye that the art
      // does not have -- the lash edges are the only part that wants a rim.
      if (close) ctx.closePath();
    }
  };

  /** Barbs off the two corners, which sharpen the almond into a slit. */
  const corners = (close: boolean) => {
    const len = spec.cornerLen;
    if (len <= 0) return;
    // Shallow, so these read as the outer tips of the lashes rather than as
    // arrowheads stuck on the ends of the eye.
    const rise = len * 0.22;
    for (const dirX of [-1, 1]) {
      const x = cx + dirX * hw;
      ctx.moveTo(x, cy - rise);
      ctx.lineTo(x + dirX * len, cy);
      ctx.lineTo(x, cy + rise);
      if (close) ctx.closePath();
    }
  };

  const spikes = (close: boolean) => () => {
    lashes(upper, spec.crown, spec.crownLen, spec.seed, close);
    // Rooted on the lid as it currently stands, so the lower lashes ride up
    // with a blink and stay attached instead of hanging in the gap.
    lashes(lower, spec.lower, spec.lowerLen, spec.seed + 5, close);
    corners(close);
  };
  const spikesFill = spikes(true);
  const spikesRim = spikes(false);

  /** Crease under the upper lid -- the inner line the art draws inside the eye. */
  const creasePath = () => {
    ctx.moveTo(cx - hw * 0.62, cy - top * 0.3);
    ctx.quadraticCurveTo(cx, cy - 2 * top * 0.74, cx + hw * 0.62, cy - top * 0.3);
  };

  const fill = (path: () => void, color: string, glow: string, blur: number, passes: number) =>
    fillPath(ctx, path, color, glow, blur, passes);
  const stroke = (
    path: () => void,
    color: string,
    width: number,
    glow: string,
    blur: number,
    passes: number,
  ) => strokePath(ctx, path, color, width, glow, blur, passes);

  // A wide, faint aura first, so the sprite carries light well past its own
  // outline the way the art does. Drawn from the outline alone -- pulling the
  // spikes into it turns the halo into a starburst.
  stroke(eyePath, "rgba(40,96,220,0.5)", 0.02, "rgba(52,116,255,0.6)", size * 0.19, 2);

  // Body next, at full bloom.
  fill(spikesFill, BODY, GLOW, size * 0.075, 3);
  stroke(eyePath, BODY, 0.034, GLOW, size * 0.085, 3);

  // Then a thin bright rim over the top of it. One pass each, and never a fill:
  // filling the spikes at this brightness blows them out to white under
  // additive blending and loses the blue entirely.
  stroke(eyePath, CORE, 0.014, CORE_GLOW, size * 0.02, 1);
  stroke(spikesRim, CORE, 0.009, CORE_GLOW, size * 0.018, 1);
  if (!shut) stroke(creasePath, CREASE, 0.01, CORE_GLOW, size * 0.016, 1);
}

/** Bakes one eye sprite. `shut` raises the lower lid and drops the slit. */
export function bakeEyeSprite(spec: EyeSpec, shut: boolean, size: number): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    // Paths are written in a 0..1 box and the transform takes them to pixels.
    // Only lineWidth follows that transform -- shadowBlur is defined in device
    // pixels, so blur radii stay expressed against `size`.
    ctx.setTransform(size, 0, 0, size, 0, 0);
    drawEye(ctx, size, spec, shut);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
