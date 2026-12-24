import { GoogleGenAI } from '@google/genai';

export interface AnalyzedTemplateBounds {
  x: number;
  y: number;
  w: number;
  h: number;
  description: string;
}

export interface AnalyzedTemplateSlot {
  id: string;
  label: string;
  x: number;
  y: number;
  w: number;
  h: number;
  rotation: number;
  radius: number;
  mode: 'duo' | 'left' | 'right';
  contentHint: 'transparent_hole' | 'solid_placeholder' | 'sample_photo';
  zIndex: number;
  borderPad: number;
}

export interface TemplateVisionAnalysis {
  suggestedName: string;
  templateBounds: AnalyzedTemplateBounds;
  hasTransparentCutouts: boolean;
  recommendedLayerMode: 'overlay' | 'background';
  notes: string;
  slots: AnalyzedTemplateSlot[];
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error(
      'GEMINI_API_KEY is not configured. Please check your key in Settings > Secrets.'
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

const ANALYSIS_PROMPT = `You are a precision computer-vision layout analyzer for a photobooth app.
Inspect this uploaded photobooth template image (which may be a blank frame with transparent/solid boxes OR a filled reference photobooth strip containing sample photographs).

Your job:
1. Identify the exact outer **templateBounds** — the outer perimeter of the actual photobooth strip/card/design itself (excluding any outer plain mockup background, wall, desk, or extra white margin around the strip). If the design fills the entire image edge-to-edge, return [0, 0, 1000, 1000].
2. Identify EVERY **photo placement slot** inside the template — every rectangular, square, rounded, scalloped-interior, or tilted window where a photograph belongs (whether it is a transparent cutout hole, a solid green/black/white placeholder box, OR already holds a sample photograph!).
   - IMPORTANT: Measure the INNER photograph image aperture tightly — DO NOT include the surrounding frame border (stamp teeth, white photo border, black film rebate, side film numbers like "TX 5063" / "28A", decorative bows, sparkles, stickers, or text captions).
   - If the template has TWO overlapping/side-by-side strips (like a twin tilted strip collage where one strip sits ON TOP of another strip), detect EACH photo window on BOTH strips individually!
   - **CRITICAL LAYERING (zIndex & borderPad)**: When strips or photo frames overlap, assign zIndex: 0 to the slots on the BACK/UNDERNEATH strip (the photos partially hidden behind the front strip), and zIndex: 1 (or 2) to the slots on the FRONT/OVERLAPPING strip! For any slot with zIndex > 0, measure borderPad accurately as the width of its solid outer frame border relative to the photo's width (for example, if the maroon strip border is ~13% of the photo width on each side, return borderPad: 0.13). If no slots overlap each other, set zIndex: 0 and borderPad: 0 for all slots.
   - Order slots logically (top-to-bottom, left-to-right).
   - Estimate rotation angle in degrees (-30 to +30; positive = clockwise, negative = counter-clockwise; 0 if straight/upright).
   - Estimate inner corner radius (0 if sharp corners, 6-40 if rounded).
   - Choose mode: "duo" if the slot holds two people side-by-side or a wide landscape/square photo; "left" or "right" only if the template clearly alternates single-person portraits across separate slots.
   - Choose recommendedLayerMode: "overlay" ONLY if the template is a transparent cutout frame (or has decorations overlapping photo edges where the frame must sit on top of photos); otherwise "background" (so user photos cleanly replace sample photos/placeholder boxes).
   - Use normalized integer coordinates from 0 to 1000: ymin, xmin, ymax, xmax relative to the FULL uploaded image.

Return ONLY valid JSON matching the schema.`;

const ANALYSIS_SCHEMA = {
  type: 'object',
  properties: {
    suggestedName: {
      type: 'string',
      description: 'Short 2-3 word descriptive name for this template.',
    },
    templateBounds: {
      type: 'object',
      properties: {
        ymin: { type: 'integer' },
        xmin: { type: 'integer' },
        ymax: { type: 'integer' },
        xmax: { type: 'integer' },
        description: { type: 'string' },
      },
      required: ['ymin', 'xmin', 'ymax', 'xmax', 'description'],
    },
    hasTransparentCutouts: {
      type: 'boolean',
    },
    recommendedLayerMode: {
      type: 'string',
      enum: ['overlay', 'background'],
    },
    notes: {
      type: 'string',
      description: 'One concise sentence summarizing the detected strip boundary and photo slots.',
    },
    slots: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          label: { type: 'string' },
          ymin: { type: 'integer' },
          xmin: { type: 'integer' },
          ymax: { type: 'integer' },
          xmax: { type: 'integer' },
          rotation: { type: 'number' },
          cornerRadius: { type: 'integer' },
          mode: {
            type: 'string',
            enum: ['duo', 'left', 'right'],
          },
          contentHint: {
            type: 'string',
            enum: ['transparent_hole', 'solid_placeholder', 'sample_photo'],
          },
          zIndex: {
            type: 'integer',
            description: '0 for back/underneath slots, 1 or 2 for front overlapping strip slots.',
          },
          borderPad: {
            type: 'number',
            description: 'Outer frame border width around this front slot as a fraction of slot width (0 to 0.35).',
          },
        },
        required: [
          'label',
          'ymin',
          'xmin',
          'ymax',
          'xmax',
          'rotation',
          'cornerRadius',
          'mode',
          'contentHint',
          'zIndex',
          'borderPad',
        ],
      },
    },
  },
  required: [
    'suggestedName',
    'templateBounds',
    'hasTransparentCutouts',
    'recommendedLayerMode',
    'notes',
    'slots',
  ],
};

function normalizeRect(
  ymin: unknown,
  xmin: unknown,
  ymax: unknown,
  xmax: unknown
): { x: number; y: number; w: number; h: number } {
  const y0 = clamp(Number(ymin) || 0, 0, 995) / 1000;
  const x0 = clamp(Number(xmin) || 0, 0, 995) / 1000;
  const y1 = clamp(Number(ymax) || 1000, y0 * 1000 + 25, 1000) / 1000;
  const x1 = clamp(Number(xmax) || 1000, x0 * 1000 + 25, 1000) / 1000;
  return {
    x: Number(x0.toFixed(4)),
    y: Number(y0.toFixed(4)),
    w: Number(clamp(x1 - x0, 0.03, 1 - x0).toFixed(4)),
    h: Number(clamp(y1 - y0, 0.03, 1 - y0).toFixed(4)),
  };
}

export async function analyzeTemplateWithGemini(
  imageDataUrl: string,
  hasClientTransparency: boolean
): Promise<TemplateVisionAnalysis> {
  const match = imageDataUrl.match(/^data:(image\/(?:png|jpeg|jpg|webp));base64,([A-Za-z0-9+/=]+)$/);
  if (!match) {
    throw new Error('Provide a valid PNG, JPEG, or WebP image data URL.');
  }
  const mimeType = match[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : match[1].toLowerCase();
  const base64Data = match[2];

  const ai = getGeminiClient();
  const transparencyHint = hasClientTransparency
    ? '\nNote: This image contains transparent (alpha=0) regions.'
    : '\nNote: This image is fully opaque (no transparent pixels). Detect every photo aperture or placeholder box accurately.';

  const interaction = await ai.interactions.create({
    model: 'gemini-helium',
    input: [
      {
        type: 'image',
        mime_type: mimeType,
        data: base64Data,
      },
      {
        type: 'text',
        text: `${ANALYSIS_PROMPT}${transparencyHint}`,
      },
    ],
    generation_config: {
      thinking_level: 'low',
    },
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: ANALYSIS_SCHEMA,
    },
    store: false,
  });

  const rawText = interaction.output_text?.trim();
  if (!rawText) {
    throw new Error('Vision analyzer returned an empty response. Please try again.');
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error('Vision analyzer returned invalid JSON. Please try again.');
  }

  const rawBounds = (parsed.templateBounds ?? {}) as Record<string, unknown>;
  const boundsRect = normalizeRect(
    rawBounds.ymin ?? 0,
    rawBounds.xmin ?? 0,
    rawBounds.ymax ?? 1000,
    rawBounds.xmax ?? 1000
  );

  const rawSlots = Array.isArray(parsed.slots) ? parsed.slots : [];
  const slots: AnalyzedTemplateSlot[] = rawSlots.slice(0, 12).map((item, idx) => {
    const s = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
    const rect = normalizeRect(s.ymin, s.xmin, s.ymax, s.xmax);
    const mode = s.mode === 'left' || s.mode === 'right' ? s.mode : 'duo';
    const contentHint =
      s.contentHint === 'transparent_hole' || s.contentHint === 'solid_placeholder'
        ? s.contentHint
        : 'sample_photo';
    return {
      id: `slot-${idx + 1}`,
      label: String(s.label ?? `Photo ${idx + 1}`).trim().slice(0, 28) || `Photo ${idx + 1}`,
      x: rect.x,
      y: rect.y,
      w: rect.w,
      h: rect.h,
      rotation: Number(clamp(Number(s.rotation) || 0, -35, 35).toFixed(1)),
      radius: Math.round(clamp(Number(s.cornerRadius) || 0, 0, 60)),
      mode,
      contentHint,
      zIndex: Math.round(clamp(Number(s.zIndex) || 0, 0, 5)),
      borderPad: Number(clamp(Number(s.borderPad) || 0, 0, 0.4).toFixed(3)),
    };
  });

  if (slots.length === 0) {
    throw new Error('No photo windows could be identified in this image. Try adding slots manually.');
  }

  const hasTransparentCutouts = Boolean(parsed.hasTransparentCutouts) || hasClientTransparency;
  const recommendedLayerMode: 'overlay' | 'background' =
    parsed.recommendedLayerMode === 'overlay' && hasTransparentCutouts
      ? 'overlay'
      : 'background';

  return {
    suggestedName: String(parsed.suggestedName ?? '').trim().slice(0, 42) || 'Custom Template',
    templateBounds: {
      ...boundsRect,
      description: String(rawBounds.description ?? 'Detected template boundary').slice(0, 120),
    },
    hasTransparentCutouts,
    recommendedLayerMode,
    notes: String(parsed.notes ?? `Detected ${slots.length} photo windows.`).slice(0, 200),
    slots,
  };
}
