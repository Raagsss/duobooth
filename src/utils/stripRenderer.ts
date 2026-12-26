import {
  FRAME_PALETTES,
  type BorderWeight,
  type CornerStyle,
  type CustomTemplate,
  type FilterType,
  type FramePalette,
  type FramePattern,
  type SeamStyle,
  type StampFont,
  type StudioOptions,
} from '../types/booth';

const CAPTURE_WIDTH = 500;
const CAPTURE_HEIGHT = 700; // Exact 5:7 portrait ratio matching live viewfinder

export function captureMirroredHalfFrame(video: HTMLVideoElement | null): string | null {
  if (!video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
    return null;
  }

  const canvas = document.createElement('canvas');
  canvas.width = CAPTURE_WIDTH;
  canvas.height = CAPTURE_HEIGHT;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const vw = video.videoWidth;
  const vh = video.videoHeight;
  const targetRatio = CAPTURE_WIDTH / CAPTURE_HEIGHT;
  const sourceRatio = vw / vh;

  let sx = 0;
  let sy = 0;
  let sw = vw;
  let sh = vh;

  if (sourceRatio > targetRatio) {
    sw = vh * targetRatio;
    sx = (vw - sw) / 2;
  } else {
    sh = vw / targetRatio;
    sy = (vh - sh) / 2;
  }

  ctx.translate(CAPTURE_WIDTH, 0);
  ctx.scale(-1, 1);
  ctx.drawImage(video, sx, sy, sw, sh, 0, 0, CAPTURE_WIDTH, CAPTURE_HEIGHT);

  return canvas.toDataURL('image/jpeg', 0.84);
}

export function captureMirroredSoloFrame(video: HTMLVideoElement | null): string | null {
  if (!video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
    return null;
  }

  const vw = video.videoWidth;
  const vh = video.videoHeight;
  const maxW = 1080;
  const scale = vw > maxW ? maxW / vw : 1;
  const cw = Math.round(vw * scale);
  const ch = Math.round(vh * scale);

  const canvas = document.createElement('canvas');
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.translate(cw, 0);
  ctx.scale(-1, 1);
  ctx.drawImage(video, 0, 0, vw, vh, 0, 0, cw, ch);

  return canvas.toDataURL('image/jpeg', 0.92);
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    if (!src.startsWith('data:') && !src.startsWith('blob:')) {
      img.crossOrigin = 'anonymous';
    }
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to decode photo frame'));
    img.src = src;
  });
}

// Always cover-crop so photos NEVER stretch or distort regardless of layout ratio
function drawImageCover(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  dx: number,
  dy: number,
  dw: number,
  dh: number
): void {
  const iw = img.naturalWidth || img.width || 1;
  const ih = img.naturalHeight || img.height || 1;
  const targetRatio = dw / dh;
  const imgRatio = iw / ih;

  let sx = 0;
  let sy = 0;
  let sw = iw;
  let sh = ih;

  if (imgRatio > targetRatio) {
    sw = ih * targetRatio;
    sx = (iw - sw) / 2;
  } else {
    sh = iw / targetRatio;
    sy = (ih - sh) * 0.35; // Bias slightly upward to keep heads/faces framed nicely
  }

  ctx.drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh);
}

function makeRng(seedStart: number): () => number {
  let seed = seedStart >>> 0;
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return (seed & 0xffff) / 0xffff;
  };
}

function getBorderMultiplier(weight: BorderWeight): number {
  if (weight === 'compact') return 0.78;
  if (weight === 'wide') return 1.26;
  return 1;
}

function getSeamWidth(seam: SeamStyle): number {
  if (seam === 'seamless') return 0;
  if (seam === 'gap') return 14;
  return 2;
}

function getFontDeclaration(font: StampFont, size: number, weight: number): string {
  if (font === 'serif') return `${weight} ${size}px "Cormorant Garamond", Georgia, serif`;
  if (font === 'sans') return `${weight} ${size}px "Plus Jakarta Sans", -apple-system, sans-serif`;
  if (font === 'script') return `${weight} ${size}px "Great Vibes", cursive`;
  if (font === 'hand') return `${weight} ${size}px "Dancing Script", cursive`;
  return `${weight} ${size}px "IBM Plex Mono", ui-monospace, monospace`;
}

// Compute crisp evenly-spaced notch positions along an edge of length `len`
function getSymmetricPositions(len: number, targetPitch: number, endInset: number): number[] {
  const usable = Math.max(0, len - endInset * 2);
  const segments = Math.max(3, Math.round(usable / targetPitch));
  const step = usable / segments;
  const pts: number[] = [];
  for (let i = 0; i <= segments; i++) {
    pts.push(endInset + i * step);
  }
  return pts;
}

// Crisp perforated postage-stamp card with delicate uniform semicircular edge notches
function createPerforatedCard(
  w: number,
  h: number,
  fill: string,
  notchRadius: number,
  notchPitch: number
): HTMLCanvasElement {
  const off = document.createElement('canvas');
  off.width = Math.ceil(w);
  off.height = Math.ceil(h);
  const ctx = off.getContext('2d');
  if (!ctx) return off;

  ctx.fillStyle = fill;
  ctx.fillRect(0, 0, off.width, off.height);

  ctx.globalCompositeOperation = 'destination-out';

  const endInset = notchPitch * 0.65;
  const xs = getSymmetricPositions(w, notchPitch, endInset);
  const ys = getSymmetricPositions(h, notchPitch, endInset);

  for (const cx of xs) {
    ctx.beginPath();
    ctx.arc(cx, 0, notchRadius, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(cx, h, notchRadius, 0, Math.PI * 2);
    ctx.fill();
  }

  for (const cy of ys) {
    ctx.beginPath();
    ctx.arc(0, cy, notchRadius, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(w, cy, notchRadius, 0, Math.PI * 2);
    ctx.fill();
  }

  // Slight corner nip for authentic die-cut postage silhouette
  const cornerR = notchRadius * 0.7;
  for (const [kx, ky] of [
    [0, 0],
    [w, 0],
    [0, h],
    [w, h],
  ]) {
    ctx.beginPath();
    ctx.arc(kx, ky, cornerR, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.globalCompositeOperation = 'source-over';
  return off;
}

// Delicate uniform outward-scalloped path (for Scallop Pop frames)
function traceScallopBorder(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  bumpR: number
): void {
  const pitch = bumpR * 2.3;
  const nx = Math.max(10, Math.round(w / pitch));
  const ny = Math.max(8, Math.round(h / pitch));
  const sx = w / nx;
  const sy = h / ny;

  ctx.beginPath();
  ctx.moveTo(x, y);
  for (let i = 0; i < nx; i++) {
    ctx.quadraticCurveTo(x + (i + 0.5) * sx, y - bumpR * 1.15, x + (i + 1) * sx, y);
  }
  for (let i = 0; i < ny; i++) {
    ctx.quadraticCurveTo(x + w + bumpR * 1.15, y + (i + 0.5) * sy, x + w, y + (i + 1) * sy);
  }
  for (let i = nx - 1; i >= 0; i--) {
    ctx.quadraticCurveTo(x + (i + 0.5) * sx, y + h + bumpR * 1.15, x + i * sx, y + h);
  }
  for (let i = ny - 1; i >= 0; i--) {
    ctx.quadraticCurveTo(x - bumpR * 1.15, y + (i + 0.5) * sy, x, y + i * sy);
  }
  ctx.closePath();
}

function traceAperturePath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  corners: CornerStyle
): void {
  if (corners === 'scallop') {
    traceScallopBorder(ctx, x, y, w, h, Math.max(5, Math.min(8, w * 0.012)));
    return;
  }

  ctx.beginPath();
  if (corners === 'sharp') {
    ctx.rect(x, y, w, h);
    ctx.closePath();
    return;
  }

  if (corners === 'soft') {
    const r = Math.min(18, w * 0.032, h * 0.032);
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
    return;
  }

  // Arch cutout
  const archR = Math.min(w * 0.44, h * 0.4);
  ctx.moveTo(x, y + h);
  ctx.lineTo(x, y + archR);
  ctx.quadraticCurveTo(x, y, x + archR, y);
  ctx.lineTo(x + w - archR, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + archR);
  ctx.lineTo(x + w, y + h);
  ctx.closePath();
}

// Fine organic cotton/kraft paper texture (subtle micro-grain, never loud dirt spots)
function drawFinePaperTexture(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  baseHex: string,
  grainStrength = 0.045,
  fiberWarmth = false
): void {
  ctx.fillStyle = baseHex;
  ctx.fillRect(0, 0, w, h);

  // Subtle tileable 128x128 organic paper noise pattern for fast crisp rendering
  const tile = document.createElement('canvas');
  tile.width = 160;
  tile.height = 160;
  const tctx = tile.getContext('2d');
  if (!tctx) return;

  const imgData = tctx.createImageData(tile.width, tile.height);
  const d = imgData.data;
  const rand = makeRng(fiberWarmth ? 7019 : 3191);

  for (let i = 0; i < d.length; i += 4) {
    const v = rand();
    const isLight = v > 0.5;
    if (fiberWarmth) {
      d[i] = isLight ? 255 : 95;
      d[i + 1] = isLight ? 248 : 74;
      d[i + 2] = isLight ? 234 : 50;
      d[i + 3] = Math.round((Math.abs(v - 0.5) * 2) * 255 * grainStrength * 1.45);
    } else {
      d[i] = isLight ? 255 : 30;
      d[i + 1] = isLight ? 255 : 28;
      d[i + 2] = isLight ? 255 : 24;
      d[i + 3] = Math.round((Math.abs(v - 0.5) * 2) * 255 * grainStrength);
    }
  }
  tctx.putImageData(imgData, 0, 0);

  // Delicate tiny fibers for authentic kraft/recycled cotton feel
  tctx.lineWidth = 0.8;
  const fiberCount = fiberWarmth ? 46 : 18;
  for (let i = 0; i < fiberCount; i++) {
    const fx = rand() * tile.width;
    const fy = rand() * tile.height;
    const len = 3 + rand() * 7;
    const ang = rand() * Math.PI * 2;
    tctx.strokeStyle =
      rand() < 0.65
        ? `rgba(110, 88, 60, ${fiberWarmth ? 0.1 : 0.05})`
        : `rgba(255, 252, 245, ${fiberWarmth ? 0.12 : 0.08})`;
    tctx.beginPath();
    tctx.moveTo(fx, fy);
    tctx.lineTo(fx + Math.cos(ang) * len, fy + Math.sin(ang) * len);
    tctx.stroke();
  }

  const pat = ctx.createPattern(tile, 'repeat');
  if (pat) {
    ctx.fillStyle = pat;
    ctx.fillRect(0, 0, w, h);
  }
}

// Fine diagonal-free linen weave for TX 5063 cotton mat
function drawSubtleLinenPaper(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  drawFinePaperTexture(ctx, w, h, '#f8f6f2', 0.032, false);
  const tile = document.createElement('canvas');
  tile.width = 16;
  tile.height = 16;
  const tctx = tile.getContext('2d');
  if (!tctx) return;

  tctx.fillStyle = 'rgba(130, 122, 110, 0.03)';
  tctx.fillRect(0, 4, 16, 1);
  tctx.fillRect(0, 12, 16, 1);
  tctx.fillRect(4, 0, 1, 16);
  tctx.fillRect(12, 0, 1, 16);

  const pat = ctx.createPattern(tile, 'repeat');
  if (pat) {
    ctx.fillStyle = pat;
    ctx.fillRect(0, 0, w, h);
  }
}

// Authentic boutique pink-and-mocha leopard rosette pattern (smooth organic crescents!)
function drawBoutiqueLeopard(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number
): void {
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();

  ctx.fillStyle = '#fdf7f8';
  ctx.fillRect(x, y, w, h);

  const drawRosette = (cx: number, cy: number, scale: number, rot: number, variant: number) => {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(rot);
    ctx.scale(scale, scale);

    // Organic blush pink inner spot
    ctx.fillStyle = variant % 2 === 0 ? '#f6b3ce' : '#f29ec0';
    ctx.beginPath();
    ctx.moveTo(-18, -6);
    ctx.bezierCurveTo(-14, -22, 16, -20, 20, -4);
    ctx.bezierCurveTo(22, 12, 6, 20, -10, 16);
    ctx.bezierCurveTo(-22, 12, -22, 4, -18, -6);
    ctx.closePath();
    ctx.fill();

    // Rich mocha crescent ring strokes hugging the pink spot (open irregular collar)
    ctx.fillStyle = variant % 3 === 0 ? '#6e3a20' : '#85492b';

    // Upper-left crescent arc
    ctx.beginPath();
    ctx.moveTo(-26, -4);
    ctx.bezierCurveTo(-28, -26, -4, -34, 16, -24);
    ctx.bezierCurveTo(22, -20, 20, -12, 12, -13);
    ctx.bezierCurveTo(-2, -18, -14, -14, -16, -2);
    ctx.bezierCurveTo(-16, 4, -25, 4, -26, -4);
    ctx.closePath();
    ctx.fill();

    // Lower-right crescent arc
    ctx.beginPath();
    ctx.moveTo(26, 2);
    ctx.bezierCurveTo(30, 18, 12, 30, -8, 26);
    ctx.bezierCurveTo(-16, 24, -14, 15, -6, 16);
    ctx.bezierCurveTo(8, 18, 16, 10, 16, 2);
    ctx.bezierCurveTo(16, -4, 24, -4, 26, 2);
    ctx.closePath();
    ctx.fill();

    // Occasional tiny side comma dab
    if (variant % 2 === 0) {
      ctx.beginPath();
      ctx.ellipse(-20, 14, 6, 4, -0.5, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.beginPath();
      ctx.ellipse(24, -12, 6, 4.5, 0.4, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();
  };

  const rand = makeRng(2026);
  const stepX = 112;
  const stepY = 104;
  const cols = Math.ceil(w / stepX) + 2;
  const rows = Math.ceil(h / stepY) + 2;
  let idx = 0;

  for (let r = -1; r < rows; r++) {
    for (let c = -1; c < cols; c++) {
      const ox = c * stepX + (r % 2 === 0 ? 12 : 66) + (rand() - 0.5) * 32;
      const oy = r * stepY + 24 + (rand() - 0.5) * 28;
      const sc = 0.85 + rand() * 0.36;
      const rot = rand() * Math.PI * 2;
      drawRosette(x + ox, y + oy, sc, rot, idx++);
    }
  }

  ctx.restore();
}

function drawSparkle(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  color: string
): void {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.fillStyle = color;
  ctx.beginPath();
  const inner = radius * 0.22;
  for (let i = 0; i < 4; i++) {
    const angle = (i * Math.PI) / 2;
    const mid = angle + Math.PI / 4;
    if (i === 0) ctx.moveTo(Math.cos(angle) * radius, Math.sin(angle) * radius);
    else ctx.lineTo(Math.cos(angle) * radius, Math.sin(angle) * radius);
    ctx.quadraticCurveTo(0, 0, Math.cos(mid) * inner, Math.sin(mid) * inner);
  }
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

// Refined minimalist linework ribbon bow (delicate editorial stroke, never chunky clip-art)
function drawMinimalBow(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  scale = 1,
  color = '#1b1a1b'
): void {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(scale, scale);

  // Soft drop shadow
  ctx.shadowColor = 'rgba(0,0,0,0.18)';
  ctx.shadowBlur = 8;
  ctx.shadowOffsetY = 3;

  ctx.fillStyle = color;
  // Tapered tails
  ctx.beginPath();
  ctx.moveTo(-4, 4);
  ctx.bezierCurveTo(-18, 36, -42, 68, -32, 108);
  ctx.lineTo(-22, 96);
  ctx.bezierCurveTo(-24, 64, -8, 34, 0, 8);
  ctx.closePath();
  ctx.fill();

  ctx.beginPath();
  ctx.moveTo(4, 4);
  ctx.bezierCurveTo(18, 36, 40, 62, 48, 98);
  ctx.lineTo(36, 92);
  ctx.bezierCurveTo(28, 62, 10, 34, 0, 8);
  ctx.closePath();
  ctx.fill();

  // Slender elegant loops
  ctx.beginPath();
  ctx.moveTo(0, -2);
  ctx.bezierCurveTo(-34, -30, -70, -14, -62, 10);
  ctx.bezierCurveTo(-56, 26, -24, 18, 0, 6);
  ctx.closePath();
  ctx.fill();

  ctx.beginPath();
  ctx.moveTo(0, -2);
  ctx.bezierCurveTo(34, -30, 70, -14, 62, 10);
  ctx.bezierCurveTo(56, 26, 24, 18, 0, 6);
  ctx.closePath();
  ctx.fill();

  // Center highlight folds
  ctx.shadowColor = 'transparent';
  ctx.strokeStyle = 'rgba(255,255,255,0.28)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(-12, -2);
  ctx.quadraticCurveTo(-38, -12, -48, 4);
  ctx.moveTo(12, -2);
  ctx.quadraticCurveTo(38, -12, 48, 4);
  ctx.stroke();

  // Crisp small knot
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.roundRect(-9, -6, 18, 16, 6);
  ctx.fill();

  ctx.restore();
}

function applyToneAndGrain(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  filter: FilterType,
  grain: boolean,
  vignette: boolean,
  seedOffset: number
): void {
  const needsPixels = filter !== 'original' || grain;
  if (needsPixels) {
    const imgData = ctx.getImageData(x, y, w, h);
    const d = imgData.data;
    const rand = makeRng(1337 + seedOffset * 9973);

    for (let i = 0; i < d.length; i += 4) {
      let r = d[i];
      let g = d[i + 1];
      let b = d[i + 2];

      if (filter === 'mono') {
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        const c = Math.min(255, Math.max(0, (lum - 128) * 1.15 + 128));
        r = c;
        g = c;
        b = c;
      } else if (filter === 'warm') {
        r = Math.min(255, r * 1.07 + 8);
        g = Math.min(255, g * 1.015 + 1);
        b = Math.max(0, b * 0.9);
      } else if (filter === 'fade') {
        r = r * 0.85 + 26;
        g = g * 0.85 + 25;
        b = b * 0.85 + 29;
      } else if (filter === 'sepia') {
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        // Authentic silver-gelatin warm sepia tone (matches TX 5063 reference!)
        r = Math.min(255, lum * 1.06 + 10);
        g = Math.min(255, lum * 0.99 + 4);
        b = Math.max(0, lum * 0.84 - 4);
      } else if (filter === 'cool') {
        r = Math.max(0, r * 0.92);
        g = Math.min(255, g * 1.01 + 2);
        b = Math.min(255, b * 1.09 + 8);
      }

      if (grain) {
        const n = (rand() - 0.5) * 16;
        r = Math.min(255, Math.max(0, r + n));
        g = Math.min(255, Math.max(0, g + n));
        b = Math.min(255, Math.max(0, b + n));
      }

      d[i] = r;
      d[i + 1] = g;
      d[i + 2] = b;
    }

    ctx.putImageData(imgData, x, y);
  }

  if (vignette) {
    const cx = x + w / 2;
    const cy = y + h / 2;
    const radius = Math.max(w, h) * 0.72;
    const grad = ctx.createRadialGradient(cx, cy, radius * 0.36, cx, cy, radius);
    grad.addColorStop(0, 'rgba(0,0,0,0)');
    grad.addColorStop(1, 'rgba(0,0,0,0.36)');
    ctx.fillStyle = grad;
    ctx.fillRect(x, y, w, h);
  }
}

function drawSurfacePattern(
  ctx: CanvasRenderingContext2D,
  canvasW: number,
  canvasH: number,
  palette: FramePalette,
  pattern: FramePattern
): void {
  drawSurfacePatternRect(ctx, 0, 0, canvasW, canvasH, palette.bg, palette.isDark, palette.patternLine, pattern);
}

function drawSurfacePatternRect(
  ctx: CanvasRenderingContext2D,
  rx: number,
  ry: number,
  rw: number,
  rh: number,
  baseHex: string,
  isDark: boolean,
  patternLine: string,
  pattern: FramePattern
): void {
  ctx.save();
  ctx.beginPath();
  ctx.rect(rx, ry, rw, rh);
  ctx.clip();

  if (pattern === 'speckle') {
    ctx.translate(rx, ry);
    drawFinePaperTexture(ctx, rw, rh, baseHex, isDark ? 0.04 : 0.06, !isDark);
    ctx.restore();
    return;
  }
  if (pattern === 'leopard') {
    drawBoutiqueLeopard(ctx, rx, ry, rw, rh);
    ctx.restore();
    return;
  }
  if (pattern === 'grid') {
    ctx.strokeStyle = patternLine;
    ctx.lineWidth = 1.25;
    const step = 30;
    for (let x = rx + step; x < rx + rw; x += step) {
      ctx.beginPath();
      ctx.moveTo(x + 0.5, ry);
      ctx.lineTo(x + 0.5, ry + rh);
      ctx.stroke();
    }
    for (let y = ry + step; y < ry + rh; y += step) {
      ctx.beginPath();
      ctx.moveTo(rx, y + 0.5);
      ctx.lineTo(rx + rw, y + 0.5);
      ctx.stroke();
    }
  } else if (pattern === 'stripes') {
    ctx.strokeStyle = patternLine;
    ctx.lineWidth = 8;
    const step = 30;
    for (let x = rx + 14; x < rx + rw; x += step) {
      ctx.beginPath();
      ctx.moveTo(x, ry);
      ctx.lineTo(x, ry + rh);
      ctx.stroke();
    }
  }
  ctx.restore();
}

function drawSparkleCluster(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  size: number,
  primaryColor: string,
  secondaryColor: string,
  flip = false
): void {
  const dir = flip ? -1 : 1;
  drawSparkle(ctx, cx, cy, size, primaryColor);
  drawSparkle(ctx, cx + dir * size * 1.15, cy - size * 0.78, size * 0.48, secondaryColor);
  drawSparkle(ctx, cx - dir * size * 0.62, cy + size * 1.05, size * 0.34, secondaryColor);
}

function drawFramedExposure(
  ctx: CanvasRenderingContext2D,
  exposure: HTMLCanvasElement,
  x: number,
  y: number,
  w: number,
  h: number,
  palette: FramePalette,
  options: StudioOptions,
  outlineColor?: string,
  outlineWidth = 0
): void {
  ctx.save();
  traceAperturePath(ctx, x, y, w, h, options.corners);
  ctx.clip();
  ctx.drawImage(exposure, x, y, w, h);
  ctx.restore();

  if (outlineColor && outlineWidth > 0) {
    ctx.save();
    traceAperturePath(ctx, x, y, w, h, options.corners);
    ctx.strokeStyle = outlineColor;
    ctx.lineWidth = outlineWidth;
    ctx.stroke();
    ctx.restore();
  }

  drawFrameAccent(ctx, x, y, w, h, palette, options.pattern, options.corners);
}

function drawFrameAccent(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  palette: FramePalette,
  pattern: FramePattern,
  corners: CornerStyle
): void {
  if (pattern === 'hairline') {
    const inset = 8;
    ctx.save();
    ctx.strokeStyle = palette.isDark ? 'rgba(255,255,255,0.28)' : 'rgba(17,17,16,0.24)';
    ctx.lineWidth = 1.5;
    traceAperturePath(ctx, x - inset, y - inset, w + inset * 2, h + inset * 2, corners);
    ctx.stroke();
    ctx.restore();
  } else if (pattern === 'corners') {
    const size = 24;
    const pad = -3;
    ctx.save();
    ctx.fillStyle = palette.isDark ? '#e6e4de' : '#1f1e1c';

    for (const [cx, cy, dx, dy] of [
      [x + pad, y + pad, size, size],
      [x + w - pad, y + pad, -size, size],
      [x + pad, y + h - pad, size, -size],
      [x + w - pad, y + h - pad, -size, -size],
    ]) {
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + dx, cy);
      ctx.lineTo(cx, cy + dy);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  }
}

function drawFilmSprockets(
  ctx: CanvasRenderingContext2D,
  canvasW: number,
  canvasH: number,
  railWidth: number,
  palette: FramePalette
): void {
  const holeW = Math.round(railWidth * 0.44);
  const holeH = Math.round(holeW * 1.28);
  const holeR = 5;
  const pitch = holeH + 30;
  const holeFill = palette.isDark ? '#f7f7f5' : '#1b1b19';

  ctx.save();
  ctx.fillStyle = holeFill;
  const leftX = Math.round((railWidth - holeW) / 2);
  const rightX = Math.round(canvasW - railWidth + (railWidth - holeW) / 2);

  for (let y = 32; y + holeH < canvasH - 28; y += pitch) {
    ctx.beginPath();
    ctx.roundRect(leftX, y, holeW, holeH, holeR);
    ctx.fill();
    ctx.beginPath();
    ctx.roundRect(rightX, y, holeW, holeH, holeR);
    ctx.fill();
  }
  ctx.restore();
}

// Build exact aspect-ratio-safe duo frame offscreen canvas (ZERO stretching!)
function buildDuoExposureCanvas(
  leftImg: HTMLImageElement,
  rightImg: HTMLImageElement,
  duoW: number,
  duoH: number,
  seamBg: string,
  options: StudioOptions,
  seedOffset: number
): HTMLCanvasElement {
  const seamW = getSeamWidth(options.seam);
  const halfW = (duoW - seamW) / 2;

  const off = document.createElement('canvas');
  off.width = Math.round(duoW);
  off.height = Math.round(duoH);
  const octx = off.getContext('2d');
  if (!octx) return off;

  octx.fillStyle = seamBg;
  octx.fillRect(0, 0, off.width, off.height);

  drawImageCover(octx, leftImg, 0, 0, halfW, duoH);
  drawImageCover(octx, rightImg, halfW + seamW, 0, halfW, duoH);

  applyToneAndGrain(
    octx,
    0,
    0,
    off.width,
    off.height,
    options.filter,
    options.grain,
    options.vignette,
    seedOffset
  );

  if (seamW > 0) {
    octx.fillStyle = seamBg;
    octx.fillRect(halfW, 0, seamW, duoH);
  }

  return off;
}

function buildSingleExposureCanvas(
  img: HTMLImageElement,
  w: number,
  h: number,
  options: StudioOptions,
  seedOffset: number
): HTMLCanvasElement {
  const off = document.createElement('canvas');
  off.width = Math.max(1, Math.round(w));
  off.height = Math.max(1, Math.round(h));
  const octx = off.getContext('2d');
  if (!octx) return off;

  drawImageCover(octx, img, 0, 0, off.width, off.height);
  applyToneAndGrain(
    octx,
    0,
    0,
    off.width,
    off.height,
    options.filter,
    options.grain,
    options.vignette,
    seedOffset
  );
  return off;
}

function drawDuoExposure(
  ctx: CanvasRenderingContext2D,
  leftImg: HTMLImageElement,
  rightImg: HTMLImageElement,
  x: number,
  y: number,
  duoW: number,
  duoH: number,
  palette: FramePalette,
  options: StudioOptions,
  seedOffset: number
): void {
  const off = buildDuoExposureCanvas(leftImg, rightImg, duoW, duoH, palette.bg, options, seedOffset);
  ctx.save();
  traceAperturePath(ctx, x, y, duoW, duoH, options.corners);
  ctx.clip();
  ctx.drawImage(off, x, y, duoW, duoH);
  ctx.restore();
  drawFrameAccent(ctx, x, y, duoW, duoH, palette, options.pattern, options.corners);
}

function drawSingleExposure(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  x: number,
  y: number,
  w: number,
  h: number,
  palette: FramePalette,
  options: StudioOptions,
  seedOffset: number
): void {
  const off = buildSingleExposureCanvas(img, w, h, options, seedOffset);
  ctx.save();
  traceAperturePath(ctx, x, y, w, h, options.corners);
  ctx.clip();
  ctx.drawImage(off, x, y, w, h);
  ctx.restore();
  drawFrameAccent(ctx, x, y, w, h, palette, options.pattern, options.corners);
}

function drawFooterStamp(
  ctx: CanvasRenderingContext2D,
  centerX: number,
  centerY: number,
  palette: FramePalette,
  options: StudioOptions
): void {
  const cleanCaption = options.caption.trim();
  const cleanSubtitle = options.subtitle.trim();
  const dateStr = new Date()
    .toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'short',
      day: '2-digit',
    })
    .toUpperCase();

  const lines: { text: string; color: string; font: string }[] = [];

  if (cleanCaption) {
    const isExpressive =
      options.stampFont === 'serif' || options.stampFont === 'script' || options.stampFont === 'hand';
    const displayCaption = isExpressive ? cleanCaption : cleanCaption.toUpperCase();
    const size =
      options.stampFont === 'script'
        ? 44
        : options.stampFont === 'hand'
          ? 38
          : options.stampFont === 'serif'
            ? 32
            : options.stampFont === 'sans'
              ? 22
              : 20;
    lines.push({
      text: displayCaption,
      color: palette.text,
      font: getFontDeclaration(options.stampFont, size, 600),
    });
  }

  const metaParts: string[] = [];
  if (cleanSubtitle) metaParts.push(cleanSubtitle.toUpperCase());
  if (options.showDate) metaParts.push(dateStr);

  if (metaParts.length > 0) {
    lines.push({
      text: metaParts.join('  ·  '),
      color: palette.sub,
      font: getFontDeclaration('mono', 14, 400),
    });
  }

  if (lines.length === 0) return;

  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  if (lines.length === 1) {
    ctx.fillStyle = lines[0].color;
    ctx.font = lines[0].font;
    ctx.fillText(lines[0].text, centerX, centerY);
  } else {
    ctx.fillStyle = lines[0].color;
    ctx.font = lines[0].font;
    ctx.fillText(lines[0].text, centerX, centerY - 16);

    ctx.fillStyle = lines[1].color;
    ctx.font = lines[1].font;
    ctx.fillText(lines[1].text, centerX, centerY + 20);
  }

  ctx.restore();
}

export async function renderStripToCanvas(
  canvas: HTMLCanvasElement,
  localFrames: string[],
  partnerFrames: string[],
  localOnLeft: boolean,
  options: StudioOptions,
  customTemplate?: CustomTemplate | null,
  isSolo = false
): Promise<void> {
  const soloMode = isSolo || partnerFrames.length === 0;
  const maxAvailable = soloMode
    ? localFrames.length
    : Math.min(localFrames.length, partnerFrames.length);
  if (maxAvailable === 0) return;

  const isCustomRender = options.layout === 'custom' && Boolean(customTemplate);
  const targetCount = isCustomRender
    ? maxAvailable
    : Math.min(maxAvailable, options.cutCount);

  if (typeof document !== 'undefined' && document.fonts) {
    if (
      (options.stampFont === 'serif' ||
        options.stampFont === 'script' ||
        options.stampFont === 'hand') &&
      !document.getElementById('duobooth-stamp-fonts')
    ) {
      await new Promise<void>((resolve) => {
        const timer = window.setTimeout(resolve, 2500);
        const done = () => {
          window.clearTimeout(timer);
          resolve();
        };
        const link = document.createElement('link');
        link.id = 'duobooth-stamp-fonts';
        link.rel = 'stylesheet';
        link.href =
          'https://fonts.googleapis.com/css2?family=Cormorant+Garamond:wght@500;600&family=Dancing+Script:wght@600;700&family=Great+Vibes&display=swap';
        link.onload = done;
        link.onerror = done;
        document.head.appendChild(link);
      });
    }
    const loaders: Promise<unknown>[] = [];
    if (options.stampFont === 'serif') {
      loaders.push(document.fonts.load('600 32px "Cormorant Garamond"'));
    }
    if (options.stampFont === 'script') {
      loaders.push(document.fonts.load('400 132px "Great Vibes"'));
    }
    if (options.stampFont === 'hand') {
      loaders.push(document.fonts.load('700 76px "Dancing Script"'));
    }
    await Promise.allSettled(loaders);
  }

  const effectiveLocalOnLeft = options.flipSides ? !localOnLeft : localOnLeft;
  const indices = Array.from({ length: maxAvailable }, (_, i) => i);
  if (options.reverseOrder) indices.reverse();
  const chosenIndices = indices.slice(0, targetCount);

  const pairs = await Promise.all(
    chosenIndices.map(async (i) => {
      if (soloMode) {
        const localImg = await loadImage(localFrames[i]);
        return [localImg, localImg];
      }
      const [localImg, partnerImg] = await Promise.all([
        loadImage(localFrames[i]),
        loadImage(partnerFrames[i]),
      ]);
      return effectiveLocalOnLeft ? [localImg, partnerImg] : [partnerImg, localImg];
    })
  );

  const palette = FRAME_PALETTES[options.frame] ?? FRAME_PALETTES.white;
  const weight = getBorderMultiplier(options.borderWeight);
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  // =========================================================================
  // CUSTOM UPLOADED TEMPLATE (PNG / JPEG / WebP converted to slot layout)
  // =========================================================================
  if (options.layout === 'custom' && customTemplate) {
    const tplImg = await loadImage(customTemplate.imageUrl);
    const natW = tplImg.naturalWidth || customTemplate.width || 1200;
    const natH = tplImg.naturalHeight || customTemplate.height || 1800;
    const targetScale = natW < 1000 ? 1200 / natW : Math.min(1, 2000 / Math.max(natW, natH));
    const canvasW = Math.round(natW * targetScale);
    const canvasH = Math.round(natH * targetScale);

    canvas.width = canvasW;
    canvas.height = canvasH;
    ctx.clearRect(0, 0, canvasW, canvasH);

    const drawAllSlots = () => {
      const radiusScale = canvasW / 1200;
      const seamColor = palette.cardBg;

      // Compute independent sequential shot indices per channel so Left/Right/Duo templates
      // (e.g. 3 Left + 3 Right = 3 clicks each) map every captured photo cleanly in order.
      let leftCount = 0;
      let rightCount = 0;
      for (const s of customTemplate.slots) {
        if (s.mode === 'left') leftCount += 1;
        else if (s.mode === 'right') rightCount += 1;
      }
      const duoOffset = Math.max(leftCount, rightCount);
      let leftCursor = 0;
      let rightCursor = 0;
      let duoCursor = 0;
      const slotPairIndices = customTemplate.slots.map((s) => {
        if (s.mode === 'left') return leftCursor++;
        if (s.mode === 'right') return rightCursor++;
        return duoOffset + duoCursor++;
      });

      // Keep original index so photo shot assignment stays consistent, then sort back-to-front by zIndex
      const ordered = customTemplate.slots
        .map((slot, origIdx) => ({ slot, origIdx }))
        .sort((a, b) => (a.slot.zIndex ?? 0) - (b.slot.zIndex ?? 0) || a.origIdx - b.origIdx);

      // Helper: punch out higher-zIndex frames (and continuous tilted strips connecting stacked slots)
      const maskHigherLayers = (
        lctx: CanvasRenderingContext2D,
        occluders: typeof ordered
      ) => {
        if (occluders.length === 0) return;

        lctx.save();
        lctx.globalCompositeOperation = 'destination-out';
        lctx.fillStyle = '#000000';

        // 1. Punch out every individual higher-layer slot with its border guard padding
        for (const { slot: occ } of occluders) {
          const ox = occ.x * canvasW;
          const oy = occ.y * canvasH;
          const ow = Math.max(4, occ.w * canvasW);
          const oh = Math.max(4, occ.h * canvasH);
          const padFrac = occ.borderPad && occ.borderPad > 0 ? occ.borderPad : 0.11;
          const padX = ow * padFrac;
          const padY = Math.max(ow * padFrac, oh * Math.min(padFrac * 1.15, 0.25));

          lctx.save();
          lctx.translate(ox + ow / 2, oy + oh / 2);
          if (occ.rotation) lctx.rotate((occ.rotation * Math.PI) / 180);
          lctx.fillRect(-ow / 2 - padX, -oh / 2 - padY, ow + padX * 2, oh + padY * 2);
          lctx.restore();
        }

        // 2. Group stacked same-strip occluders (same zIndex, similar rotation) and bridge divider bars
        const used = new Set<number>();
        for (let i = 0; i < occluders.length; i++) {
          if (used.has(i)) continue;
          const base = occluders[i].slot;
          const baseZ = base.zIndex ?? 0;
          const baseRot = base.rotation || 0;
          const rad = (baseRot * Math.PI) / 180;
          const cos = Math.cos(-rad);
          const sin = Math.sin(-rad);
          const baseCx = (base.x + base.w / 2) * canvasW;
          const baseCy = (base.y + base.h / 2) * canvasH;
          const baseW = base.w * canvasW;

          const group = [base];
          used.add(i);

          for (let j = i + 1; j < occluders.length; j++) {
            if (used.has(j)) continue;
            const cand = occluders[j].slot;
            if ((cand.zIndex ?? 0) !== baseZ) continue;
            if (Math.abs((cand.rotation || 0) - baseRot) > 4.5) continue;

            const candCx = (cand.x + cand.w / 2) * canvasW;
            const candCy = (cand.y + cand.h / 2) * canvasH;
            // Measure horizontal offset in the strip's own rotated coordinate system
            const dx = candCx - baseCx;
            const dy = candCy - baseCy;
            const localX = dx * cos - dy * sin;
            if (Math.abs(localX) < Math.max(baseW, cand.w * canvasW) * 0.42) {
              group.push(cand);
              used.add(j);
            }
          }

          if (group.length >= 2) {
            let minLocalX = Infinity;
            let maxLocalX = -Infinity;
            let minLocalY = Infinity;
            let maxLocalY = -Infinity;

            for (const g of group) {
              const gCx = (g.x + g.w / 2) * canvasW;
              const gCy = (g.y + g.h / 2) * canvasH;
              const gW = g.w * canvasW;
              const gH = g.h * canvasH;
              const padFrac = g.borderPad && g.borderPad > 0 ? g.borderPad : 0.11;
              const padX = gW * padFrac;
              const padY = gW * padFrac;

              const dx = gCx - baseCx;
              const dy = gCy - baseCy;
              const lx = dx * cos - dy * sin;
              const ly = dx * sin + dy * cos;

              minLocalX = Math.min(minLocalX, lx - gW / 2 - padX);
              maxLocalX = Math.max(maxLocalX, lx + gW / 2 + padX);
              minLocalY = Math.min(minLocalY, ly - gH / 2 - padY);
              maxLocalY = Math.max(maxLocalY, ly + gH / 2 + padY);
            }

            lctx.save();
            lctx.translate(baseCx, baseCy);
            if (baseRot) lctx.rotate(rad);
            lctx.fillRect(
              minLocalX,
              minLocalY,
              maxLocalX - minLocalX,
              maxLocalY - minLocalY
            );
            lctx.restore();
          }
        }

        lctx.restore();
      };

      const renderSlotToCtx = (
        targetCtx: CanvasRenderingContext2D,
        slot: CustomTemplate['slots'][number],
        origIdx: number
      ) => {
        const pairIdx = soloMode ? origIdx : slotPairIndices[origIdx] ?? origIdx;
        const pair = pairs[pairIdx % pairs.length];
        if (!pair) return;

        const sx = slot.x * canvasW;
        const sy = slot.y * canvasH;
        const sw = Math.max(4, slot.w * canvasW);
        const sh = Math.max(4, slot.h * canvasH);
        const padBleed = customTemplate.layerMode === 'overlay' ? 3 : 0;
        const drawW = sw + padBleed * 2;
        const drawH = sh + padBleed * 2;

        const exposure =
          soloMode || slot.mode === 'left'
            ? buildSingleExposureCanvas(pair[0], drawW, drawH, options, origIdx + 1)
            : slot.mode === 'right'
              ? buildSingleExposureCanvas(pair[1], drawW, drawH, options, origIdx + 1)
              : buildDuoExposureCanvas(pair[0], pair[1], drawW, drawH, seamColor, options, origIdx + 1);

        const rad = Math.max(0, Math.min(slot.radius * radiusScale, Math.min(drawW, drawH) / 2));

        targetCtx.save();
        targetCtx.translate(sx + sw / 2, sy + sh / 2);
        if (slot.rotation) {
          targetCtx.rotate((slot.rotation * Math.PI) / 180);
        }
        targetCtx.beginPath();
        if (rad > 0) {
          targetCtx.roundRect(-drawW / 2, -drawH / 2, drawW, drawH, rad);
        } else {
          targetCtx.rect(-drawW / 2, -drawH / 2, drawW, drawH);
        }
        targetCtx.clip();
        targetCtx.drawImage(exposure, -drawW / 2, -drawH / 2, drawW, drawH);
        targetCtx.restore();
      };

      ordered.forEach(({ slot, origIdx }) => {
        const myZ = slot.zIndex ?? 0;
        const occluders = ordered.filter((o) => (o.slot.zIndex ?? 0) > myZ);

        if (occluders.length > 0 && customTemplate.layerMode !== 'overlay') {
          // Draw lower-layer photo to isolated canvas, subtract higher-layer strip frames, then composite
          const off = document.createElement('canvas');
          off.width = canvasW;
          off.height = canvasH;
          const octx = off.getContext('2d');
          if (!octx) return;

          renderSlotToCtx(octx, slot, origIdx);
          maskHigherLayers(octx, occluders);
          ctx.drawImage(off, 0, 0);
        } else {
          renderSlotToCtx(ctx, slot, origIdx);
        }
      });
    };

    if (customTemplate.layerMode === 'overlay') {
      if (!customTemplate.hasTransparency) {
        ctx.fillStyle = palette.bg;
        ctx.fillRect(0, 0, canvasW, canvasH);
      }
      drawAllSlots();
      ctx.drawImage(tplImg, 0, 0, canvasW, canvasH);
    } else {
      ctx.drawImage(tplImg, 0, 0, canvasW, canvasH);
      drawAllSlots();
    }

    if (options.accent === 'sparkles') {
      const s = Math.round(Math.max(18, canvasW * 0.03));
      const primary = palette.isDark ? '#f7bfd2' : '#d49a3a';
      const secondary = palette.isDark ? '#fff4df' : '#1b1a1b';
      drawSparkleCluster(ctx, s * 2.1, s * 2.1, s, primary, secondary, false);
      drawSparkleCluster(ctx, canvasW - s * 2.1, canvasH - s * 2.4, s, primary, secondary, true);
    } else if (options.accent === 'bow') {
      const bowScale = Math.max(0.55, Math.min(1.2, canvasW / 1000));
      const bowColor = palette.isDark ? '#efc0cf' : '#1b1a1b';
      drawMinimalBow(ctx, canvasW / 2, Math.max(36, 36 * bowScale), bowScale, bowColor);
    }
    return;
  }

  // =========================================================================
  // PLAIN STRIP FALLBACK (used when no uploaded custom template is selected)
  // =========================================================================
  const frameW = soloMode ? 600 : 720;
  const frameH = soloMode ? 450 : 504;
  const cols = 1;
  const pad = Math.round(36 * weight);
  const gap = Math.round(20 * weight);
  const footerH = 112;
  const canvasW = pad * 2 + frameW;
  const canvasH = pad * 2 + frameH * pairs.length + gap * (pairs.length - 1) + footerH;

  canvas.width = canvasW;
  canvas.height = canvasH;

  ctx.fillStyle = palette.bg;
  ctx.fillRect(0, 0, canvasW, canvasH);
  drawSurfacePattern(ctx, canvasW, canvasH, palette, options.pattern);

  ctx.strokeStyle = palette.border;
  ctx.lineWidth = 2;
  ctx.strokeRect(1, 1, canvasW - 2, canvasH - 2);

  pairs.forEach(([leftImg, rightImg], idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const x = pad + col * (frameW + gap);
    const y = pad + row * (frameH + gap);

    if (soloMode) {
      drawSingleExposure(ctx, leftImg, x, y, frameW, frameH, palette, options, idx + 1);
    } else {
      drawDuoExposure(ctx, leftImg, rightImg, x, y, frameW, frameH, palette, options, idx + 1);
    }
  });

  if (options.accent === 'sparkles') {
    const primary = palette.isDark ? '#f7bfd2' : palette.text;
    const secondary = palette.isDark ? '#fff4df' : palette.sub;
    drawSparkleCluster(ctx, pad + 26, canvasH - footerH / 2, 18, primary, secondary, false);
    drawSparkleCluster(ctx, canvasW - pad - 26, canvasH - footerH / 2, 18, primary, secondary, true);
  } else if (options.accent === 'bow') {
    drawMinimalBow(ctx, canvasW / 2, Math.max(28, pad * 0.7), 0.72, palette.isDark ? '#efc0cf' : '#1c1b1a');
  }

  drawFooterStamp(ctx, canvasW / 2, canvasH - footerH / 2, palette, options);
}
