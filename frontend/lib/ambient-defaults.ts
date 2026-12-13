/**
 * Generated "covers" for ambient mode on tracks without artwork.
 *
 * Kawarp's look comes from warping and blurring an image: real covers have dark areas, hard
 * edges and a few colour masses, which is what makes the motion read. A plain gradient has none
 * of that, so coverless tracks looked flat next to covered ones. Instead we paint a small
 * abstract cover on a canvas (theme colours over a mostly black field, in one of a few layouts)
 * and feed it through the exact same image path as real artwork.
 *
 * Everything is derived from a stable per-track hash, so a track always gets the same image.
 */

interface AmbientTheme {
  name: string;
  /** Main colour masses, darkest first. */
  shades: string[];
  /** Small bright accents (kept to a few percent of the image). Defaults to the brightest shade. */
  highlight?: string;
}

// Base colour for every theme is black; it fills the canvas before anything is drawn.
const BASE = "#000000";

const AMBIENT_THEMES: readonly AmbientTheme[] = [
  { name: "Green", shades: ["#0c4a2a", "#3ecf73"] },
  { name: "Red", shades: ["#6e0911", "#d0121f"] },
  { name: "Red / White", shades: ["#b5121b", "#e01b24"], highlight: "#ffffff" },
  { name: "Gray / White", shades: ["#323235", "#86868b"], highlight: "#ffffff" },
  { name: "Purple / White", shades: ["#4a1694", "#8b3dff"], highlight: "#ffffff" },
  { name: "Navy / Cyan", shades: ["#0b2a5b", "#16c2e8"] },
  { name: "Teal / Mint", shades: ["#0a4a4a", "#5ef2c8"] },
  { name: "Deep blue / White", shades: ["#0f2a8c", "#2f5bff"], highlight: "#ffffff" },
  { name: "Acid yellow", shades: ["#4a5200", "#d9f20f"] },
  { name: "Rust / Sand", shades: ["#6b2410", "#d98a4e"] },
  { name: "Ice blue / White", shades: ["#1d3a52", "#8ec5e8"], highlight: "#ffffff" },
  { name: "Emerald / Gold", shades: ["#0b5a3c", "#e0b03a"] },
];

const AMBIENT_LAYOUTS = ["scatter", "orbs", "shards", "ribbons", "confetti"] as const;
type AmbientLayout = (typeof AMBIENT_LAYOUTS)[number];

/** Same resolution as the cover thumbnails fed to Kawarp (its blur works at 128px anyway). */
const SIZE = 128;

type Rng = () => number;

function mulberry32(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function trackHash(trackId?: number, title?: string): number {
  let hash = trackId ?? 0;
  if (title) {
    for (let i = 0; i < title.length; i++) {
      hash = (hash * 31 + title.charCodeAt(i)) | 0;
    }
  }
  return hash;
}

function range(rng: Rng, min: number, max: number): number {
  return min + (max - min) * rng();
}

function pick<T>(rng: Rng, items: readonly T[]): T {
  return items[Math.floor(rng() * items.length) % items.length];
}

function withAlpha(hex: string, alpha: number): string {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

/** Soft radial mass; `core` is the fraction of the radius that stays fully opaque. */
function blob(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, color: string, alpha = 1, core = 0) {
  const g = ctx.createRadialGradient(x, y, 0, x, y, r);
  g.addColorStop(0, withAlpha(color, alpha));
  if (core > 0) g.addColorStop(core, withAlpha(color, alpha));
  g.addColorStop(1, withAlpha(color, 0));
  ctx.fillStyle = g;
  ctx.fillRect(x - r, y - r, r * 2, r * 2);
}

function disc(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, color: string) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
}

/**
 * Up to `count` points spread over the whole canvas: one per cell of a 3×3 grid (in random
 * order), jittered inside the cell, so colour never ends up bunched on one side.
 */
function spreadPoints(rng: Rng, count: number): [number, number][] {
  const cells = Array.from({ length: 9 }, (_, i) => i);
  for (let i = cells.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [cells[i], cells[j]] = [cells[j], cells[i]];
  }
  return cells.slice(0, Math.min(count, 9)).map((cell) => {
    const cx = (cell % 3) + range(rng, 0.1, 0.9);
    const cy = Math.floor(cell / 3) + range(rng, 0.1, 0.9);
    return [(cx / 3) * SIZE, (cy / 3) * SIZE];
  });
}

/** Cycles through the theme's shades so neighbouring masses differ. */
function shadeAt(theme: AmbientTheme, i: number): string {
  return theme.shades[i % theme.shades.length];
}

function drawLayout(ctx: CanvasRenderingContext2D, layout: AmbientLayout, theme: AmbientTheme, rng: Rng) {
  const bright = theme.shades[theme.shades.length - 1];
  const highlight = theme.highlight ?? bright;
  const S = SIZE;

  switch (layout) {
    case "scatter": {
      // Four to six large soft masses spread over the canvas, plus one or two hot spots.
      const points = spreadPoints(rng, 4 + Math.floor(rng() * 3));
      points.forEach(([x, y], i) => {
        blob(ctx, x, y, range(rng, 0.3, 0.46) * S, shadeAt(theme, i), range(rng, 0.75, 1), range(rng, 0.1, 0.35));
      });
      const hot = 1 + Math.floor(rng() * 2);
      for (let i = 0; i < hot; i++) {
        const [x, y] = points[(i * 3) % points.length];
        blob(ctx, x, y, range(rng, 0.09, 0.14) * S, highlight, 0.9, 0.3);
      }
      break;
    }
    case "orbs": {
      // Three or four large hard-edged discs of different sizes, each with a halo, in different areas.
      const points = spreadPoints(rng, 3 + Math.floor(rng() * 2));
      points.forEach(([x, y], i) => {
        const r = (i === 0 ? range(rng, 0.18, 0.26) : range(rng, 0.1, 0.16)) * S;
        const color = shadeAt(theme, i + 1);
        blob(ctx, x, y, r * 2.6, color, 0.5);
        disc(ctx, x, y, r, color);
        if (i === 0) blob(ctx, x - r * 0.3, y - r * 0.3, r * 0.6, highlight, 0.85);
      });
      break;
    }
    case "shards": {
      // Three to five thick bars at varied angles scattered around, one of them a thin highlight.
      const points = spreadPoints(rng, 3 + Math.floor(rng() * 3));
      const baseAngle = range(rng, 0, Math.PI);
      points.forEach(([x, y], i) => {
        const isAccent = i === 0;
        const length = range(rng, 0.45, 0.75) * S;
        const thickness = (isAccent ? range(rng, 0.05, 0.08) : range(rng, 0.13, 0.22)) * S;
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(baseAngle + range(rng, -0.7, 0.7));
        ctx.fillStyle = isAccent ? highlight : shadeAt(theme, i);
        ctx.fillRect(-length / 2, -thickness / 2, length, thickness);
        ctx.restore();
      });
      break;
    }
    case "ribbons": {
      // Two or three thick curves winding across the canvas through different areas.
      const count = 2 + Math.floor(rng() * 2);
      ctx.lineCap = "round";
      for (let i = 0; i < count; i++) {
        const [p0, p1, p2, p3] = spreadPoints(rng, 4);
        ctx.strokeStyle = i === count - 1 && theme.highlight ? highlight : shadeAt(theme, i);
        ctx.lineWidth = (i === count - 1 ? range(rng, 0.05, 0.08) : range(rng, 0.13, 0.21)) * S;
        ctx.beginPath();
        ctx.moveTo(p0[0], p0[1]);
        ctx.bezierCurveTo(p1[0], p1[1], p2[0], p2[1], p3[0], p3[1]);
        ctx.stroke();
      }
      break;
    }
    case "confetti": {
      // Medium blobs and dots across the whole canvas, a few of them highlights.
      for (let pass = 0; pass < 2; pass++) {
        spreadPoints(rng, 9).forEach(([x, y], i) => {
          if (rng() < 0.4) return;
          const color = rng() < 0.15 ? highlight : shadeAt(theme, i + pass);
          if (rng() < 0.5) {
            disc(ctx, x, y, range(rng, 0.06, 0.1) * S, color);
          } else {
            blob(ctx, x, y, range(rng, 0.13, 0.21) * S, color, 0.9, 0.4);
          }
        });
      }
      break;
    }
  }
}

/** Paints one generated cover onto a fresh 128×128 canvas. */
function renderAmbientDefault(theme: AmbientTheme, layout: AmbientLayout, seed: number): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = SIZE;
  canvas.height = SIZE;
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;
  ctx.fillStyle = BASE;
  ctx.fillRect(0, 0, SIZE, SIZE);
  drawLayout(ctx, layout, theme, mulberry32(seed));
  return canvas;
}

export interface AmbientDefault {
  /** Stable identifier of this image (theme, layout and seed), for change detection. */
  key: string;
  canvas: HTMLCanvasElement;
}

const cache = new Map<string, AmbientDefault>();
const CACHE_LIMIT = 32;

/** The generated cover for a coverless track; the same track always gets the same image. */
export function getAmbientDefault(trackId?: number, title?: string): AmbientDefault {
  const hash = trackHash(trackId, title);
  const rng = mulberry32(hash);
  const themeIndex = Math.abs(hash) % AMBIENT_THEMES.length;
  const layout = pick(rng, AMBIENT_LAYOUTS);
  const seed = Math.floor(rng() * 4294967296);
  const key = `${themeIndex}:${layout}:${seed}`;

  const cached = cache.get(key);
  if (cached) return cached;

  const result = { key, canvas: renderAmbientDefault(AMBIENT_THEMES[themeIndex], layout, seed) };
  if (cache.size >= CACHE_LIMIT) {
    cache.delete(cache.keys().next().value!);
  }
  cache.set(key, result);
  return result;
}
