import { auth } from '../lib/firebase';
import type { CustomTemplateSlot, TemplateLayerMode } from '../types/booth';

export type DetectionMethod =
  | 'vision-ai'
  | 'transparency'
  | 'chroma'
  | 'solid-boxes'
  | 'suggested-grid';

export interface TemplateBounds {
  x: number;
  y: number;
  w: number;
  h: number;
  description: string;
}

export interface TemplateAnalysisResult {
  imageDataUrl: string;
  width: number;
  height: number;
  hasTransparency: boolean;
  layerMode: TemplateLayerMode;
  method: DetectionMethod;
  templateBounds: TemplateBounds;
  suggestedName?: string;
  slots: CustomTemplateSlot[];
  note: string;
}

const MAX_UPLOAD_DIMENSION = 2000;
const ANALYSIS_MAX_SIDE = 280;
const SNAP_MAX_SIDE = 800;

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not read the selected image file.'));
    img.src = src;
  });
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Failed to read image data.'));
      }
    };
    reader.onerror = () => reject(new Error('Failed to read image file.'));
    reader.readAsDataURL(file);
  });
}

function normalizeImageDataUrl(img: HTMLImageElement, preferPng: boolean): {
  dataUrl: string;
  width: number;
  height: number;
} {
  const natW = img.naturalWidth || img.width;
  const natH = img.naturalHeight || img.height;
  const scale = Math.min(1, MAX_UPLOAD_DIMENSION / Math.max(natW, natH));
  const width = Math.max(100, Math.round(natW * scale));
  const height = Math.max(100, Math.round(natH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas is unavailable in this browser.');
  ctx.drawImage(img, 0, 0, width, height);

  const dataUrl = preferPng
    ? canvas.toDataURL('image/png')
    : canvas.toDataURL('image/jpeg', 0.92);
  return { dataUrl, width, height };
}

interface RawBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  area: number;
}

function sortAndConvertBoxes(boxes: RawBox[], aw: number, ah: number): CustomTemplateSlot[] {
  // Sort reading order: top row to bottom row (with row tolerance), then left to right
  const sorted = [...boxes].sort((a, b) => {
    const aCy = (a.minY + a.maxY) / 2;
    const bCy = (b.minY + b.maxY) / 2;
    const tol = Math.min(a.maxY - a.minY, b.maxY - b.minY) * 0.45;
    if (Math.abs(aCy - bCy) > tol) return aCy - bCy;
    return a.minX - b.minX;
  });

  // Deduplicate heavily overlapping boxes (keep the cleaner/larger one)
  const kept: RawBox[] = [];
  for (const box of sorted) {
    const overlapped = kept.some((k) => {
      const ix = Math.max(0, Math.min(k.maxX, box.maxX) - Math.max(k.minX, box.minX));
      const iy = Math.max(0, Math.min(k.maxY, box.maxY) - Math.max(k.minY, box.minY));
      const inter = ix * iy;
      const boxArea = (box.maxX - box.minX + 1) * (box.maxY - box.minY + 1);
      return inter / Math.max(1, boxArea) > 0.65;
    });
    if (!overlapped) kept.push(box);
  }

  return kept.slice(0, 8).map((b, idx) => {
    // Expand by 1 analysis pixel? No, tighten slightly so photos never leave hairline gap
    const x = Math.max(0, Math.min(0.96, b.minX / aw));
    const y = Math.max(0, Math.min(0.96, b.minY / ah));
    const w = Math.max(0.06, Math.min(1 - x, (b.maxX - b.minX + 1) / aw));
    const h = Math.max(0.06, Math.min(1 - y, (b.maxY - b.minY + 1) / ah));
    return {
      id: `slot-${idx + 1}`,
      x: Number(x.toFixed(4)),
      y: Number(y.toFixed(4)),
      w: Number(w.toFixed(4)),
      h: Number(h.toFixed(4)),
      radius: 0,
      rotation: 0,
      mode: 'duo',
    };
  });
}

function findComponents(
  mask: Uint8Array,
  aw: number,
  ah: number,
  opts: {
    ignoreBorderTouching: boolean;
    minWidthRatio: number;
    minHeightRatio: number;
    minAreaRatio: number;
    maxSpanRatio: number;
    minFillRatio: number;
  }
): RawBox[] {
  const visited = new Uint8Array(aw * ah);
  const totalPixels = aw * ah;
  const boxes: RawBox[] = [];
  const queue = new Int32Array(aw * ah);

  for (let startY = 0; startY < ah; startY++) {
    for (let startX = 0; startX < aw; startX++) {
      const startIdx = startY * aw + startX;
      if (!mask[startIdx] || visited[startIdx]) continue;

      let head = 0;
      let tail = 0;
      queue[tail++] = startIdx;
      visited[startIdx] = 1;

      let minX = startX;
      let maxX = startX;
      let minY = startY;
      let maxY = startY;
      let touchesBorder = false;
      let area = 0;

      while (head < tail) {
        const cur = queue[head++];
        const cx = cur % aw;
        const cy = (cur - cx) / aw;
        area++;

        if (cx === 0 || cy === 0 || cx === aw - 1 || cy === ah - 1) {
          touchesBorder = true;
        }
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;

        if (cx > 0 && mask[cur - 1] && !visited[cur - 1]) {
          visited[cur - 1] = 1;
          queue[tail++] = cur - 1;
        }
        if (cx < aw - 1 && mask[cur + 1] && !visited[cur + 1]) {
          visited[cur + 1] = 1;
          queue[tail++] = cur + 1;
        }
        if (cy > 0 && mask[cur - aw] && !visited[cur - aw]) {
          visited[cur - aw] = 1;
          queue[tail++] = cur - aw;
        }
        if (cy < ah - 1 && mask[cur + aw] && !visited[cur + aw]) {
          visited[cur + aw] = 1;
          queue[tail++] = cur + aw;
        }
      }

      if (opts.ignoreBorderTouching && touchesBorder) continue;

      const bw = maxX - minX + 1;
      const bh = maxY - minY + 1;
      const bboxArea = bw * bh;
      const fillRatio = area / Math.max(1, bboxArea);

      if (
        bw / aw >= opts.minWidthRatio &&
        bh / ah >= opts.minHeightRatio &&
        area / totalPixels >= opts.minAreaRatio &&
        bw / aw <= opts.maxSpanRatio &&
        bh / ah <= opts.maxSpanRatio &&
        fillRatio >= opts.minFillRatio
      ) {
        boxes.push({ minX, minY, maxX, maxY, area });
      }
    }
  }

  return boxes;
}

function buildSuggestedGrid(width: number, height: number): CustomTemplateSlot[] {
  const ratio = width / Math.max(1, height);
  // Tall classic strip (4 cuts)
  if (ratio <= 0.45) {
    return [0, 1, 2, 3].map((i) => ({
      id: `slot-${i + 1}`,
      x: 0.09,
      y: Number((0.05 + i * 0.215).toFixed(4)),
      w: 0.82,
      h: 0.195,
      radius: 0,
      rotation: 0,
      mode: 'duo',
    }));
  }
  // Medium portrait strip (3 cuts)
  if (ratio <= 0.68) {
    return [0, 1, 2].map((i) => ({
      id: `slot-${i + 1}`,
      x: 0.1,
      y: Number((0.06 + i * 0.275).toFixed(4)),
      w: 0.8,
      h: 0.245,
      radius: 0,
      rotation: 0,
      mode: 'duo',
    }));
  }
  // Portrait/square 2x2 grid
  if (ratio <= 1.25) {
    return [
      { id: 'slot-1', x: 0.07, y: 0.08, w: 0.41, h: 0.36, radius: 0, rotation: 0, mode: 'duo' },
      { id: 'slot-2', x: 0.52, y: 0.08, w: 0.41, h: 0.36, radius: 0, rotation: 0, mode: 'duo' },
      { id: 'slot-3', x: 0.07, y: 0.48, w: 0.41, h: 0.36, radius: 0, rotation: 0, mode: 'duo' },
      { id: 'slot-4', x: 0.52, y: 0.48, w: 0.41, h: 0.36, radius: 0, rotation: 0, mode: 'duo' },
    ];
  }
  // Landscape 2-up or 4-up
  return [
    { id: 'slot-1', x: 0.06, y: 0.12, w: 0.42, h: 0.72, radius: 0, rotation: 0, mode: 'duo' },
    { id: 'slot-2', x: 0.52, y: 0.12, w: 0.42, h: 0.72, radius: 0, rotation: 0, mode: 'duo' },
  ];
}

function getBorderAverageColor(data: Uint8ClampedArray, aw: number, ah: number): [number, number, number] {
  let r = 0;
  let g = 0;
  let b = 0;
  let count = 0;
  const sample = (x: number, y: number) => {
    const p = (y * aw + x) * 4;
    r += data[p];
    g += data[p + 1];
    b += data[p + 2];
    count++;
  };
  for (let x = 0; x < aw; x += 2) {
    sample(x, 0);
    sample(x, ah - 1);
  }
  for (let y = 0; y < ah; y += 2) {
    sample(0, y);
    sample(aw - 1, y);
  }
  return count ? [r / count, g / count, b / count] : [255, 255, 255];
}

function analyzeImagePixels(img: HTMLImageElement): {
  hasTransparency: boolean;
  layerMode: TemplateLayerMode;
  method: DetectionMethod;
  slots: CustomTemplateSlot[];
  note: string;
} {
  const natW = img.naturalWidth || img.width;
  const natH = img.naturalHeight || img.height;
  const scale = Math.min(1, ANALYSIS_MAX_SIDE / Math.max(natW, natH));
  const aw = Math.max(40, Math.round(natW * scale));
  const ah = Math.max(40, Math.round(natH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = aw;
  canvas.height = ah;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    return {
      hasTransparency: false,
      layerMode: 'background',
      method: 'suggested-grid',
      slots: buildSuggestedGrid(natW, natH),
      note: 'Added starter photo slots—drag or resize them to match your template.',
    };
  }
  ctx.drawImage(img, 0, 0, aw, ah);
  const { data } = ctx.getImageData(0, 0, aw, ah);

  // 1. Check transparency (PNG / WebP cutout frames)
  const alphaMask = new Uint8Array(aw * ah);
  let transparentCount = 0;
  for (let i = 0; i < aw * ah; i++) {
    if (data[i * 4 + 3] < 185) {
      alphaMask[i] = 1;
      transparentCount++;
    }
  }
  const hasTransparency = transparentCount > aw * ah * 0.015;

  if (hasTransparency) {
    const holeBoxes = findComponents(alphaMask, aw, ah, {
      ignoreBorderTouching: true,
      minWidthRatio: 0.14,
      minHeightRatio: 0.08,
      minAreaRatio: 0.018,
      maxSpanRatio: 0.96,
      minFillRatio: 0.55,
    });
    if (holeBoxes.length > 0) {
      return {
        hasTransparency: true,
        layerMode: 'overlay',
        method: 'transparency',
        slots: sortAndConvertBoxes(holeBoxes, aw, ah),
        note: `Detected ${holeBoxes.length} transparent cutout ${holeBoxes.length === 1 ? 'window' : 'windows'}. Photos will sit cleanly underneath.`,
      };
    }
  }

  // 2. Check chroma-key boxes (bright green or magenta placeholder windows)
  const chromaMask = new Uint8Array(aw * ah);
  let chromaCount = 0;
  for (let i = 0; i < aw * ah; i++) {
    const p = i * 4;
    const r = data[p];
    const g = data[p + 1];
    const b = data[p + 2];
    const isGreen = g > 145 && g - r > 55 && g - b > 55;
    const isMagenta = r > 145 && b > 145 && r - g > 55 && b - g > 55;
    if (isGreen || isMagenta) {
      chromaMask[i] = 1;
      chromaCount++;
    }
  }
  if (chromaCount > aw * ah * 0.04) {
    const chromaBoxes = findComponents(chromaMask, aw, ah, {
      ignoreBorderTouching: true,
      minWidthRatio: 0.14,
      minHeightRatio: 0.08,
      minAreaRatio: 0.02,
      maxSpanRatio: 0.94,
      minFillRatio: 0.65,
    });
    if (chromaBoxes.length > 0) {
      return {
        hasTransparency,
        layerMode: 'background',
        method: 'chroma',
        slots: sortAndConvertBoxes(chromaBoxes, aw, ah),
        note: `Detected ${chromaBoxes.length} solid green/magenta placeholder ${chromaBoxes.length === 1 ? 'box' : 'boxes'}. Use "Cut out slot boxes" if you want rounded borders on top.`,
      };
    }
  }

  // 3. Check flat solid interior rectangles (white, black, grey placeholder boxes in JPG/PNG)
  const [br, bg, bb] = getBorderAverageColor(data, aw, ah);
  const flatMask = new Uint8Array(aw * ah);
  for (let y = 1; y < ah - 1; y++) {
    for (let x = 1; x < aw - 1; x++) {
      const i = y * aw + x;
      const p = i * 4;
      const pL = (y * aw + (x - 1)) * 4;
      const pR = (y * aw + (x + 1)) * 4;
      const pU = ((y - 1) * aw + x) * 4;
      const pD = ((y + 1) * aw + x) * 4;
      const grad =
        Math.abs(data[pR] - data[pL]) +
        Math.abs(data[pR + 1] - data[pL + 1]) +
        Math.abs(data[pR + 2] - data[pL + 2]) +
        Math.abs(data[pD] - data[pU]) +
        Math.abs(data[pD + 1] - data[pU + 1]) +
        Math.abs(data[pD + 2] - data[pU + 2]);

      const distFromBorder =
        Math.abs(data[p] - br) + Math.abs(data[p + 1] - bg) + Math.abs(data[p + 2] - bb);

      if (grad < 26 && distFromBorder > 40) {
        flatMask[i] = 1;
      }
    }
  }

  const solidBoxes = findComponents(flatMask, aw, ah, {
    ignoreBorderTouching: true,
    minWidthRatio: 0.16,
    minHeightRatio: 0.08,
    minAreaRatio: 0.02,
    maxSpanRatio: 0.88,
    minFillRatio: 0.72,
  });

  if (solidBoxes.length >= 1) {
    return {
      hasTransparency,
      layerMode: 'background',
      method: 'solid-boxes',
      slots: sortAndConvertBoxes(solidBoxes, aw, ah),
      note: `Auto-detected ${solidBoxes.length} flat photo ${solidBoxes.length === 1 ? 'box' : 'boxes'}. Drag any corner to fine-tune the alignment.`,
    };
  }

  // 4. Fallback: clean suggested layout slots based on aspect ratio
  const suggested = buildSuggestedGrid(natW, natH);
  return {
    hasTransparency,
    layerMode: hasTransparency ? 'overlay' : 'background',
    method: 'suggested-grid',
    slots: suggested,
    note: `No clear cutout holes found—placed ${suggested.length} starter slots to match your image ratio. Drag or add slots to position them exactly.`,
  };
}

const FULL_BOUNDS: TemplateBounds = {
  x: 0,
  y: 0,
  w: 1,
  h: 1,
  description: 'Full image boundary',
};

function detectHasTransparency(img: HTMLImageElement): boolean {
  const natW = img.naturalWidth || img.width;
  const natH = img.naturalHeight || img.height;
  const scale = Math.min(1, ANALYSIS_MAX_SIDE / Math.max(natW, natH));
  const aw = Math.max(20, Math.round(natW * scale));
  const ah = Math.max(20, Math.round(natH * scale));

  const c = document.createElement('canvas');
  c.width = aw;
  c.height = ah;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  if (!ctx) return false;
  ctx.drawImage(img, 0, 0, aw, ah);
  const { data } = ctx.getImageData(0, 0, aw, ah);

  let transparentCount = 0;
  for (let i = 0; i < aw * ah; i++) {
    if (data[i * 4 + 3] < 185) transparentCount++;
  }
  return transparentCount > aw * ah * 0.015;
}

// Compute outer non-transparent bounding box for transparent PNGs
function detectAlphaOuterBounds(img: HTMLImageElement): TemplateBounds {
  const natW = img.naturalWidth || img.width;
  const natH = img.naturalHeight || img.height;
  const scale = Math.min(1, ANALYSIS_MAX_SIDE / Math.max(natW, natH));
  const aw = Math.max(20, Math.round(natW * scale));
  const ah = Math.max(20, Math.round(natH * scale));
  const c = document.createElement('canvas');
  c.width = aw;
  c.height = ah;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  if (!ctx) return FULL_BOUNDS;
  ctx.drawImage(img, 0, 0, aw, ah);
  const { data } = ctx.getImageData(0, 0, aw, ah);

  let minX = aw;
  let minY = ah;
  let maxX = 0;
  let maxY = 0;
  for (let y = 0; y < ah; y++) {
    for (let x = 0; x < aw; x++) {
      if (data[(y * aw + x) * 4 + 3] > 20) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX <= minX || maxY <= minY) return FULL_BOUNDS;
  return {
    x: Number((minX / aw).toFixed(4)),
    y: Number((minY / ah).toFixed(4)),
    w: Number(((maxX - minX + 1) / aw).toFixed(4)),
    h: Number(((maxY - minY + 1) / ah).toFixed(4)),
    description: 'Outer opaque frame boundary',
  };
}

// Refine upright slot edges flush to the nearest crisp contrast border OR alpha cutout edge
export async function snapSlotsToPixelEdges(
  imageDataUrl: string,
  slots: CustomTemplateSlot[],
  snapAlphaOnly = false
): Promise<CustomTemplateSlot[]> {
  const img = await loadImage(imageDataUrl);
  const natW = img.naturalWidth || img.width;
  const natH = img.naturalHeight || img.height;
  const scale = Math.min(1, SNAP_MAX_SIDE / Math.max(natW, natH));
  const sw = Math.max(60, Math.round(natW * scale));
  const sh = Math.max(60, Math.round(natH * scale));

  const c = document.createElement('canvas');
  c.width = sw;
  c.height = sh;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  if (!ctx) return slots;
  ctx.drawImage(img, 0, 0, sw, sh);
  const { data } = ctx.getImageData(0, 0, sw, sh);

  const colorDiff = (x1: number, y1: number, x2: number, y2: number): number => {
    const p1 = (y1 * sw + x1) * 4;
    const p2 = (y2 * sw + x2) * 4;
    return (
      Math.abs(data[p1] - data[p2]) +
      Math.abs(data[p1 + 1] - data[p2 + 1]) +
      Math.abs(data[p1 + 2] - data[p2 + 2]) +
      Math.abs(data[p1 + 3] - data[p2 + 3]) * 2
    );
  };

  const alphaAt = (x: number, y: number): number => data[(y * sw + x) * 4 + 3];

  const findHorizontalEdge = (
    predY: number,
    xStart: number,
    xEnd: number,
    searchPx: number
  ): number => {
    const y0 = Math.max(2, predY - searchPx);
    const y1 = Math.min(sh - 3, predY + searchPx);
    const step = Math.max(1, Math.floor((xEnd - xStart) / 60));
    let bestY = predY;
    let bestScore = -1;

    for (let y = y0; y <= y1; y++) {
      let score = 0;
      let count = 0;
      for (let x = xStart; x <= xEnd; x += step) {
        if (snapAlphaOnly) {
          score += Math.abs(alphaAt(x, y + 1) - alphaAt(x, y - 1));
        } else {
          score += colorDiff(x, y - 1, x, y + 1);
        }
        count++;
      }
      const avg = count ? score / count : 0;
      // Slight preference to stay closer to predicted line if tie
      const weighted = avg * (1 - Math.abs(y - predY) / (searchPx * 6 + 1));
      if (weighted > bestScore && avg > 24) {
        bestScore = weighted;
        bestY = y;
      }
    }
    return bestY;
  };

  const findVerticalEdge = (
    predX: number,
    yStart: number,
    yEnd: number,
    searchPx: number
  ): number => {
    const x0 = Math.max(2, predX - searchPx);
    const x1 = Math.min(sw - 3, predX + searchPx);
    const step = Math.max(1, Math.floor((yEnd - yStart) / 60));
    let bestX = predX;
    let bestScore = -1;

    for (let x = x0; x <= x1; x++) {
      let score = 0;
      let count = 0;
      for (let y = yStart; y <= yEnd; y += step) {
        if (snapAlphaOnly) {
          score += Math.abs(alphaAt(x + 1, y) - alphaAt(x - 1, y));
        } else {
          score += colorDiff(x - 1, y, x + 1, y);
        }
        count++;
      }
      const avg = count ? score / count : 0;
      const weighted = avg * (1 - Math.abs(x - predX) / (searchPx * 6 + 1));
      if (weighted > bestScore && avg > 24) {
        bestScore = weighted;
        bestX = x;
      }
    }
    return bestX;
  };

  return slots.map((slot) => {
    if (Math.abs(slot.rotation) > 2.5) return slot;

    const px0 = Math.round(slot.x * sw);
    const py0 = Math.round(slot.y * sh);
    const px1 = Math.round((slot.x + slot.w) * sw);
    const py1 = Math.round((slot.y + slot.h) * sh);
    const bw = px1 - px0;
    const bh = py1 - py0;
    if (bw < 16 || bh < 16) return slot;

    const innerX0 = Math.round(px0 + bw * 0.2);
    const innerX1 = Math.round(px1 - bw * 0.2);
    const innerY0 = Math.round(py0 + bh * 0.2);
    const innerY1 = Math.round(py1 - bh * 0.2);

    const searchX = Math.max(6, Math.round(Math.min(bw * 0.14, sw * 0.04)));
    const searchY = Math.max(6, Math.round(Math.min(bh * 0.14, sh * 0.04)));

    const newTop = findHorizontalEdge(py0, innerX0, innerX1, searchY);
    const newBottom = findHorizontalEdge(py1, innerX0, innerX1, searchY);
    const newLeft = findVerticalEdge(px0, innerY0, innerY1, searchX);
    const newRight = findVerticalEdge(px1, innerY0, innerY1, searchX);

    const validX = newRight - newLeft > bw * 0.65 && newRight - newLeft < bw * 1.3;
    const validY = newBottom - newTop > bh * 0.65 && newBottom - newTop < bh * 1.3;
    if (!validX || !validY) return slot;

    const nx = Math.max(0, Math.min(0.97, newLeft / sw));
    const ny = Math.max(0, Math.min(0.97, newTop / sh));
    const nw = Math.max(0.04, Math.min(1 - nx, (newRight - newLeft) / sw));
    const nh = Math.max(0.04, Math.min(1 - ny, (newBottom - newTop) / sh));

    return {
      ...slot,
      x: Number(nx.toFixed(4)),
      y: Number(ny.toFixed(4)),
      w: Number(nw.toFixed(4)),
      h: Number(nh.toFixed(4)),
    };
  });
}

// Crop uploaded template tightly to detected outer boundary and remap every photo slot
export async function cropTemplateToBounds(
  imageDataUrl: string,
  bounds: TemplateBounds,
  slots: CustomTemplateSlot[],
  keepPng: boolean
): Promise<{
  imageDataUrl: string;
  width: number;
  height: number;
  slots: CustomTemplateSlot[];
  bounds: TemplateBounds;
}> {
  const img = await loadImage(imageDataUrl);
  const natW = img.naturalWidth || img.width;
  const natH = img.naturalHeight || img.height;

  const cx = Math.max(0, Math.floor(bounds.x * natW));
  const cy = Math.max(0, Math.floor(bounds.y * natH));
  const cw = Math.max(100, Math.min(natW - cx, Math.round(bounds.w * natW)));
  const ch = Math.max(100, Math.min(natH - cy, Math.round(bounds.h * natH)));

  const canvas = document.createElement('canvas');
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable.');
  ctx.drawImage(img, cx, cy, cw, ch, 0, 0, cw, ch);

  const remappedSlots: CustomTemplateSlot[] = slots.map((s) => {
    const absX = s.x * natW - cx;
    const absY = s.y * natH - cy;
    const absW = s.w * natW;
    const absH = s.h * natH;
    const nx = Math.max(0, Math.min(0.96, absX / cw));
    const ny = Math.max(0, Math.min(0.96, absY / ch));
    const nw = Math.max(0.04, Math.min(1 - nx, absW / cw));
    const nh = Math.max(0.04, Math.min(1 - ny, absH / ch));
    return {
      ...s,
      x: Number(nx.toFixed(4)),
      y: Number(ny.toFixed(4)),
      w: Number(nw.toFixed(4)),
      h: Number(nh.toFixed(4)),
    };
  });

  const nextUrl = keepPng
    ? canvas.toDataURL('image/png')
    : canvas.toDataURL('image/jpeg', 0.93);

  return {
    imageDataUrl: nextUrl,
    width: cw,
    height: ch,
    slots: remappedSlots,
    bounds: FULL_BOUNDS,
  };
}

async function analyzeWithVisionApi(
  imageDataUrl: string,
  hasTransparency: boolean
): Promise<{
  suggestedName: string;
  templateBounds: TemplateBounds;
  hasTransparency: boolean;
  layerMode: TemplateLayerMode;
  slots: CustomTemplateSlot[];
  note: string;
}> {
  const idToken = await auth.currentUser?.getIdToken();
  if (!idToken) {
    throw new Error('Sign in with the admin Google account to analyze templates.');
  }

  const res = await fetch('/api/templates/analyze', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({ imageDataUrl, hasTransparency }),
  });

  const payload = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(
      typeof payload?.error === 'string'
        ? payload.error
        : 'Vision analyzer failed to inspect template boundaries.'
    );
  }

  const rawSlots = Array.isArray(payload.slots) ? payload.slots : [];
  const rawBounds = payload.templateBounds as TemplateBounds | undefined;
  const convertedSlots: CustomTemplateSlot[] = rawSlots.map(
    (s: Record<string, unknown>, idx: number) => ({
      id: typeof s.id === 'string' ? s.id : `slot-${idx + 1}`,
      x: Number(s.x) || 0,
      y: Number(s.y) || 0,
      w: Number(s.w) || 0.4,
      h: Number(s.h) || 0.25,
      radius: Number(s.radius) || 0,
      rotation: Number(s.rotation) || 0,
      mode: s.mode === 'left' || s.mode === 'right' ? s.mode : 'duo',
      zIndex: Math.max(0, Math.min(10, Math.round(Number(s.zIndex) || 0))),
      borderPad: Number(Math.max(0, Math.min(0.4, Number(s.borderPad) || 0)).toFixed(3)),
    })
  );

  // Snap upright boxes sharply to frame borders / cutout edges
  const snappedSlots = await snapSlotsToPixelEdges(
    imageDataUrl,
    convertedSlots,
    Boolean(payload.hasTransparentCutouts)
  );

  return {
    suggestedName: String(payload.suggestedName ?? '').trim(),
    templateBounds: rawBounds ?? FULL_BOUNDS,
    hasTransparency: Boolean(payload.hasTransparentCutouts) || hasTransparency,
    layerMode: payload.recommendedLayerMode === 'overlay' ? 'overlay' : 'background',
    slots: snappedSlots,
    note: String(
      payload.notes ??
        `Detected template boundary and ${snappedSlots.length} photo placement windows.`
    ),
  };
}

export async function analyzeUploadedTemplateFile(file: File): Promise<TemplateAnalysisResult> {
  const validTypes = ['image/png', 'image/jpeg', 'image/jpg', 'image/webp'];
  if (!validTypes.includes(file.type.toLowerCase())) {
    throw new Error('Please choose a PNG, JPEG, or WebP image file.');
  }
  if (file.size > 12_000_000) {
    throw new Error('Please choose an image smaller than 12 MB.');
  }

  const rawDataUrl = await readFileAsDataUrl(file);
  const img = await loadImage(rawDataUrl);
  const hasTransparency = detectHasTransparency(img);
  const keepPng = file.type.toLowerCase() === 'image/png' || hasTransparency;
  const normalized = normalizeImageDataUrl(img, keepPng);

  // If image has genuine enclosed transparent cutout holes, direct alpha detection is pixel-exact!
  if (hasTransparency) {
    const pixelAnalysis = analyzeImagePixels(img);
    if (pixelAnalysis.method === 'transparency' && pixelAnalysis.slots.length > 0) {
      const snapped = await snapSlotsToPixelEdges(normalized.dataUrl, pixelAnalysis.slots, true);
      return {
        imageDataUrl: normalized.dataUrl,
        width: normalized.width,
        height: normalized.height,
        hasTransparency: true,
        layerMode: 'overlay',
        method: 'transparency',
        templateBounds: detectAlphaOuterBounds(img),
        slots: snapped,
        note: `Exact transparent cutout scan found ${snapped.length} photo ${snapped.length === 1 ? 'window' : 'windows'}.`,
      };
    }
  }

  // Try server-side Vision AI first; fall back cleanly to on-device analysis on static hosting (e.g. Vercel)
  try {
    const vision = await analyzeWithVisionApi(normalized.dataUrl, hasTransparency);

    return {
      imageDataUrl: normalized.dataUrl,
      width: normalized.width,
      height: normalized.height,
      hasTransparency: vision.hasTransparency,
      layerMode: vision.layerMode,
      method: 'vision-ai',
      templateBounds: vision.templateBounds,
      suggestedName: vision.suggestedName,
      slots: vision.slots,
      note: vision.note,
    };
  } catch {
    const fallback = analyzeImagePixels(img);
    const snapped =
      fallback.slots.length > 0 && fallback.method !== 'suggested-grid'
        ? await snapSlotsToPixelEdges(normalized.dataUrl, fallback.slots, fallback.hasTransparency)
        : fallback.slots;
    return {
      imageDataUrl: normalized.dataUrl,
      width: normalized.width,
      height: normalized.height,
      hasTransparency: fallback.hasTransparency,
      layerMode: fallback.layerMode,
      method: fallback.method,
      templateBounds: fallback.hasTransparency ? detectAlphaOuterBounds(img) : FULL_BOUNDS,
      slots: snapped,
      note: `${fallback.note} (Local detection mode)`,
    };
  }
}

export async function reanalyzeImageDataUrl(imageDataUrl: string): Promise<{
  hasTransparency: boolean;
  layerMode: TemplateLayerMode;
  method: DetectionMethod;
  templateBounds: TemplateBounds;
  suggestedName?: string;
  slots: CustomTemplateSlot[];
  note: string;
}> {
  const img = await loadImage(imageDataUrl);
  const hasTransparency = detectHasTransparency(img);

  if (hasTransparency) {
    const pixelAnalysis = analyzeImagePixels(img);
    if (pixelAnalysis.method === 'transparency' && pixelAnalysis.slots.length > 0) {
      const snapped = await snapSlotsToPixelEdges(imageDataUrl, pixelAnalysis.slots, true);
      return {
        hasTransparency: true,
        layerMode: 'overlay',
        method: 'transparency',
        templateBounds: detectAlphaOuterBounds(img),
        slots: snapped,
        note: `Exact transparent cutout scan found ${snapped.length} photo ${snapped.length === 1 ? 'window' : 'windows'}.`,
      };
    }
  }

  try {
    const vision = await analyzeWithVisionApi(imageDataUrl, hasTransparency);
    return {
      hasTransparency: vision.hasTransparency,
      layerMode: vision.layerMode,
      method: 'vision-ai',
      templateBounds: vision.templateBounds,
      suggestedName: vision.suggestedName,
      slots: vision.slots,
      note: vision.note,
    };
  } catch {
    const fallback = analyzeImagePixels(img);
    const snapped =
      fallback.slots.length > 0 && fallback.method !== 'suggested-grid'
        ? await snapSlotsToPixelEdges(imageDataUrl, fallback.slots, fallback.hasTransparency)
        : fallback.slots;
    return {
      hasTransparency: fallback.hasTransparency,
      layerMode: fallback.layerMode,
      method: fallback.method,
      templateBounds: fallback.hasTransparency ? detectAlphaOuterBounds(img) : FULL_BOUNDS,
      slots: snapped,
      note: `${fallback.note} (Local detection mode)`,
    };
  }
}

// Convert solid color boxes inside the current slots into real transparent cutout holes (outputs PNG!)
export async function punchOutSlotBoxes(
  imageDataUrl: string,
  slots: CustomTemplateSlot[],
  tolerance = 38
): Promise<string> {
  const img = await loadImage(imageDataUrl);
  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Canvas is unavailable.');
  ctx.drawImage(img, 0, 0, w, h);

  const imageData = ctx.getImageData(0, 0, w, h);
  const data = imageData.data;

  // For each slot, sample its center color and clear matching connected pixels inside the slot bounds
  for (const slot of slots) {
    const sx0 = Math.max(0, Math.floor(slot.x * w));
    const sy0 = Math.max(0, Math.floor(slot.y * h));
    const sx1 = Math.min(w - 1, Math.ceil((slot.x + slot.w) * w));
    const sy1 = Math.min(h - 1, Math.ceil((slot.y + slot.h) * h));
    const cx = Math.floor((sx0 + sx1) / 2);
    const cy = Math.floor((sy0 + sy1) / 2);

    const cp = (cy * w + cx) * 4;
    const tr = data[cp];
    const tg = data[cp + 1];
    const tb = data[cp + 2];

    for (let y = sy0; y <= sy1; y++) {
      for (let x = sx0; x <= sx1; x++) {
        const p = (y * w + x) * 4;
        const dist = Math.sqrt(
          (data[p] - tr) ** 2 + (data[p + 1] - tg) ** 2 + (data[p + 2] - tb) ** 2
        );
        if (dist <= tolerance) {
          data[p + 3] = 0;
        } else if (dist <= tolerance + 18) {
          const factor = (dist - tolerance) / 18;
          data[p + 3] = Math.round(data[p + 3] * factor);
        }
      }
    }
  }

  ctx.putImageData(imageData, 0, 0);
  return canvas.toDataURL('image/png');
}

// Also allow cutting exact rounded rectangles out of a frame so ANY solid JPEG becomes a transparent overlay frame
export async function punchOutExactRectangles(
  imageDataUrl: string,
  slots: CustomTemplateSlot[]
): Promise<string> {
  const img = await loadImage(imageDataUrl);
  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas is unavailable.');
  ctx.drawImage(img, 0, 0, w, h);

  ctx.save();
  ctx.globalCompositeOperation = 'destination-out';
  ctx.fillStyle = '#000000';
  const radiusScale = w / 1200;

  for (const slot of slots) {
    const sx = slot.x * w;
    const sy = slot.y * h;
    const sw = slot.w * w;
    const sh = slot.h * h;
    const rad = Math.max(0, Math.min(slot.radius * radiusScale, Math.min(sw, sh) / 2));

    ctx.save();
    ctx.translate(sx + sw / 2, sy + sh / 2);
    if (slot.rotation) ctx.rotate((slot.rotation * Math.PI) / 180);
    ctx.beginPath();
    if (rad > 0) {
      ctx.roundRect(-sw / 2, -sh / 2, sw, sh, rad);
    } else {
      ctx.rect(-sw / 2, -sh / 2, sw, sh);
    }
    ctx.fill();
    ctx.restore();
  }
  ctx.restore();

  return canvas.toDataURL('image/png');
}

// Generate clean monochrome sample duo portrait data URLs for live previewing custom templates
export function generateSampleDuoFrames(): { local: string[]; partner: string[] } {
  const makePortrait = (bg: string, accent: string, label: string, offsetX: number): string => {
    const c = document.createElement('canvas');
    c.width = 500;
    c.height = 700;
    const ctx = c.getContext('2d');
    if (!ctx) return '';

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, 500, 700);

    // Subtle soft studio backdrop glow
    const grad = ctx.createRadialGradient(250, 260, 40, 250, 320, 420);
    grad.addColorStop(0, 'rgba(255,255,255,0.16)');
    grad.addColorStop(1, 'rgba(0,0,0,0.22)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 500, 700);

    // Minimalist editorial silhouette
    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.arc(250 + offsetX, 275, 86, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(250 + offsetX, 610, 165, 220, 0, 0, Math.PI * 2);
    ctx.fill();

    // Crisp subtle frame number
    ctx.fillStyle = 'rgba(255,255,255,0.52)';
    ctx.font = '500 22px "IBM Plex Mono", ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.fillText(label, 250, 650);

    return c.toDataURL('image/jpeg', 0.86);
  };

  return {
    local: [
      makePortrait('#9a968e', '#32302d', 'YOU · 01', -10),
      makePortrait('#878a8d', '#2b2d30', 'YOU · 02', 12),
      makePortrait('#a0958a', '#352f29', 'YOU · 03', -4),
      makePortrait('#8e918c', '#2d302c', 'YOU · 04', 8),
    ],
    partner: [
      makePortrait('#827d75', '#2a2723', 'PARTNER · 01', 10),
      makePortrait('#73787d', '#23262a', 'PARTNER · 02', -12),
      makePortrait('#8b7f73', '#2d2620', 'PARTNER · 03', 6),
      makePortrait('#7a7e78', '#252824', 'PARTNER · 04', -8),
    ],
  };
}
