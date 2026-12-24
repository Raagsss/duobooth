export type ViewMode = 'landing' | 'booth' | 'studio';
export type PeerRole = 'host' | 'guest';

export type LayoutType = 'strip' | 'custom';

export type TemplateSlotMode = 'duo' | 'left' | 'right';
export type TemplateLayerMode = 'overlay' | 'background';
export type TemplateAudience = 'solo' | 'duo' | 'both';
export type FeedbackMode = 'solo' | 'duo' | 'templates';

export interface FeedbackEntry {
  id: string;
  name: string;
  rating: number;
  message: string;
  mode: FeedbackMode;
  createdAt: string;
}

export interface CustomTemplateSlot {
  id: string;
  x: number; // normalized 0..1
  y: number; // normalized 0..1
  w: number; // normalized 0..1
  h: number; // normalized 0..1
  radius: number; // px relative to 1200px width
  rotation: number; // degrees -45..45
  mode: TemplateSlotMode;
  zIndex?: number; // 0 = back layer, 1 = front/overlapping layer
  borderPad?: number; // 0..0.35 normalized frame thickness around front slot for hiding lower photos
}

export interface CustomTemplate {
  id: string;
  ownerId: string;
  name: string;
  width: number;
  height: number;
  layerMode: TemplateLayerMode;
  audience?: TemplateAudience;
  hasTransparency: boolean;
  slots: CustomTemplateSlot[];
  imageUrl: string;
  createdAt: string;
  updatedAt: string;
}

export function getTemplateAudience(tpl?: CustomTemplate | null): TemplateAudience {
  if (tpl?.audience === 'solo' || tpl?.audience === 'duo') return tpl.audience;
  return 'both';
}

export function isTemplateCompatible(tpl: CustomTemplate, isSolo: boolean): boolean {
  const aud = getTemplateAudience(tpl);
  if (aud === 'both') return true;
  return isSolo ? aud === 'solo' : aud === 'duo';
}

export function getAudienceLabel(audience?: TemplateAudience): string {
  if (audience === 'solo') return 'Solo';
  if (audience === 'duo') return 'Duo';
  return 'Solo & Duo';
}

export type FilterType = 'original' | 'mono' | 'warm' | 'fade' | 'sepia' | 'cool';

export type FrameColor =
  | 'white'
  | 'cream'
  | 'blush'
  | 'sage'
  | 'butter'
  | 'slate'
  | 'navy'
  | 'oxblood'
  | 'kraft'
  | 'mocha'
  | 'ink';

export type FramePattern = 'plain' | 'hairline' | 'corners' | 'grid' | 'stripes' | 'speckle' | 'leopard';
export type CornerStyle = 'sharp' | 'soft' | 'arch' | 'scallop';
export type SeamStyle = 'hairline' | 'seamless' | 'gap';
export type BorderWeight = 'compact' | 'balanced' | 'wide';
export type StampFont = 'mono' | 'serif' | 'sans' | 'script' | 'hand';
export type AccentType = 'none' | 'sparkles' | 'bow';
export type CutCount = 2 | 3 | 4;

export interface StudioOptions {
  layout: LayoutType;
  cutCount: CutCount;
  filter: FilterType;
  frame: FrameColor;
  pattern: FramePattern;
  corners: CornerStyle;
  seam: SeamStyle;
  borderWeight: BorderWeight;
  stampFont: StampFont;
  accent: AccentType;
  caption: string;
  subtitle: string;
  showDate: boolean;
  grain: boolean;
  vignette: boolean;
  flipSides: boolean;
  reverseOrder: boolean;
  customTemplateId: string | null;
}

export interface FramePalette {
  id: FrameColor;
  label: string;
  bg: string;
  cardBg: string;
  text: string;
  sub: string;
  border: string;
  patternLine: string;
  isDark: boolean;
}

export const FRAME_PALETTES: Record<FrameColor, FramePalette> = {
  white: {
    id: 'white',
    label: 'Paper White',
    bg: '#f7f6f2',
    cardBg: '#ffffff',
    text: '#111110',
    sub: '#666662',
    border: '#dcdcd7',
    patternLine: 'rgba(17,17,16,0.08)',
    isDark: false,
  },
  cream: {
    id: 'cream',
    label: 'Warm Cream',
    bg: '#f3efe8',
    cardBg: '#faf8f4',
    text: '#1c1917',
    sub: '#726b64',
    border: '#ded6c9',
    patternLine: 'rgba(28,25,23,0.08)',
    isDark: false,
  },
  kraft: {
    id: 'kraft',
    label: 'Kraft Sand',
    bg: '#d9c9af',
    cardBg: '#e8dcc7',
    text: '#1d1610',
    sub: '#5d4d3a',
    border: '#c2ae8f',
    patternLine: 'rgba(29,22,16,0.1)',
    isDark: false,
  },
  blush: {
    id: 'blush',
    label: 'Soft Blush',
    bg: '#f2e5e6',
    cardBg: '#faf3f3',
    text: '#281f20',
    sub: '#756365',
    border: '#e1cfd1',
    patternLine: 'rgba(40,31,32,0.08)',
    isDark: false,
  },
  sage: {
    id: 'sage',
    label: 'Muted Sage',
    bg: '#e6ebe5',
    cardBg: '#f3f6f2',
    text: '#1e251e',
    sub: '#5e6b5d',
    border: '#d0d9ce',
    patternLine: 'rgba(30,37,30,0.08)',
    isDark: false,
  },
  butter: {
    id: 'butter',
    label: 'Soft Butter',
    bg: '#f5efdc',
    cardBg: '#fbf8ef',
    text: '#262116',
    sub: '#756c54',
    border: '#e2d9be',
    patternLine: 'rgba(38,33,22,0.08)',
    isDark: false,
  },
  slate: {
    id: 'slate',
    label: 'Cool Slate',
    bg: '#e7ecef',
    cardBg: '#f4f7f9',
    text: '#141a1e',
    sub: '#5b6670',
    border: '#d2dae0',
    patternLine: 'rgba(20,26,30,0.08)',
    isDark: false,
  },
  navy: {
    id: 'navy',
    label: 'Midnight Navy',
    bg: '#081742',
    cardBg: '#f8f3e8',
    text: '#faf6ee',
    sub: '#b4bedb',
    border: '#192b63',
    patternLine: 'rgba(248,243,232,0.09)',
    isDark: true,
  },
  oxblood: {
    id: 'oxblood',
    label: 'Oxblood',
    bg: '#5b0c16',
    cardBg: '#f6f3ef',
    text: '#f8f3ef',
    sub: '#ddb8bd',
    border: '#761a26',
    patternLine: 'rgba(248,243,239,0.09)',
    isDark: true,
  },
  mocha: {
    id: 'mocha',
    label: 'Espresso',
    bg: '#2b180e',
    cardBg: '#f8f4ef',
    text: '#f5efe9',
    sub: '#bfa99b',
    border: '#44281a',
    patternLine: 'rgba(245,239,233,0.09)',
    isDark: true,
  },
  ink: {
    id: 'ink',
    label: 'Ink Black',
    bg: '#10100f',
    cardBg: '#f5f5f2',
    text: '#f5f5f2',
    sub: '#9e9e97',
    border: '#2d2d2a',
    patternLine: 'rgba(245,245,242,0.09)',
    isDark: true,
  },
};

export const FRAME_LIST: FramePalette[] = [
  FRAME_PALETTES.white,
  FRAME_PALETTES.cream,
  FRAME_PALETTES.kraft,
  FRAME_PALETTES.blush,
  FRAME_PALETTES.sage,
  FRAME_PALETTES.butter,
  FRAME_PALETTES.slate,
  FRAME_PALETTES.navy,
  FRAME_PALETTES.oxblood,
  FRAME_PALETTES.mocha,
  FRAME_PALETTES.ink,
];

export const FILTER_OPTIONS: { id: FilterType; label: string }[] = [
  { id: 'original', label: 'Natural' },
  { id: 'mono', label: 'Mono' },
  { id: 'warm', label: 'Warm' },
  { id: 'fade', label: 'Fade' },
  { id: 'sepia', label: 'Sepia' },
  { id: 'cool', label: 'Cool' },
];

export const PATTERN_OPTIONS: { id: FramePattern; label: string }[] = [
  { id: 'plain', label: 'Solid' },
  { id: 'speckle', label: 'Paper' },
  { id: 'hairline', label: 'Rule' },
  { id: 'corners', label: 'Corner' },
  { id: 'grid', label: 'Grid' },
  { id: 'leopard', label: 'Spot' },
];

export const CORNER_OPTIONS: { id: CornerStyle; label: string }[] = [
  { id: 'sharp', label: 'Sharp' },
  { id: 'soft', label: 'Soft' },
  { id: 'arch', label: 'Arch' },
  { id: 'scallop', label: 'Stamp' },
];

export const SEAM_OPTIONS: { id: SeamStyle; label: string }[] = [
  { id: 'hairline', label: 'Hairline' },
  { id: 'seamless', label: 'Seamless' },
  { id: 'gap', label: 'Split' },
];

export const BORDER_OPTIONS: { id: BorderWeight; label: string }[] = [
  { id: 'compact', label: 'Slim' },
  { id: 'balanced', label: 'Classic' },
  { id: 'wide', label: 'Wide' },
];

export const STAMP_FONT_OPTIONS: { id: StampFont; label: string }[] = [
  { id: 'mono', label: 'Mono' },
  { id: 'serif', label: 'Serif' },
  { id: 'sans', label: 'Sans' },
  { id: 'script', label: 'Script' },
  { id: 'hand', label: 'Hand' },
];

export const ACCENT_OPTIONS: { id: AccentType; label: string }[] = [
  { id: 'none', label: 'None' },
  { id: 'sparkles', label: 'Sparkles' },
  { id: 'bow', label: 'Ribbon' },
];

export const CUT_COUNT_OPTIONS: { id: CutCount; label: string }[] = [
  { id: 4, label: '4 Cuts' },
  { id: 3, label: '3 Cuts' },
  { id: 2, label: '2 Cuts' },
];

export const DEFAULT_STUDIO_OPTIONS: StudioOptions = {
  layout: 'strip',
  cutCount: 4,
  filter: 'original',
  frame: 'white',
  pattern: 'plain',
  corners: 'sharp',
  seam: 'hairline',
  borderWeight: 'balanced',
  stampFont: 'mono',
  accent: 'none',
  caption: '',
  subtitle: '',
  showDate: true,
  grain: false,
  vignette: false,
  flipSides: false,
  reverseOrder: false,
  customTemplateId: null,
};

export const TOTAL_SHOTS = 4;

export function getSlotShotBreakdown(slots: CustomTemplateSlot[]): {
  leftCount: number;
  rightCount: number;
  duoCount: number;
  duoClicks: number;
  soloClicks: number;
  totalSlots: number;
} {
  let leftCount = 0;
  let rightCount = 0;
  let duoCount = 0;
  for (const s of slots) {
    if (s.mode === 'left') leftCount += 1;
    else if (s.mode === 'right') rightCount += 1;
    else duoCount += 1;
  }
  const totalSlots = slots.length;
  const duoClicks =
    totalSlots > 0 ? Math.max(1, Math.min(12, duoCount + Math.max(leftCount, rightCount))) : 0;
  const soloClicks = totalSlots > 0 ? Math.max(1, Math.min(12, totalSlots)) : 0;
  return { leftCount, rightCount, duoCount, duoClicks, soloClicks, totalSlots };
}

export function getRequiredShotCount(
  options: StudioOptions,
  customTemplate?: CustomTemplate | null,
  isSolo = false
): number {
  if (options.layout === 'custom' && customTemplate && customTemplate.slots.length > 0) {
    const { duoClicks, soloClicks } = getSlotShotBreakdown(customTemplate.slots);
    return isSolo ? soloClicks : duoClicks;
  }
  return Math.max(2, Math.min(4, options.cutCount || TOTAL_SHOTS));
}

export function getTemplateClickLabel(tpl: CustomTemplate, isSolo?: boolean): string {
  const aud = getTemplateAudience(tpl);
  const { duoClicks, soloClicks, totalSlots } = getSlotShotBreakdown(tpl.slots);
  if (isSolo === true || aud === 'solo') {
    return `${soloClicks} ${soloClicks === 1 ? 'click' : 'clicks'}`;
  }
  if (isSolo === false || aud === 'duo') {
    if (duoClicks < totalSlots) {
      return `${duoClicks} ${duoClicks === 1 ? 'click' : 'clicks'} (${totalSlots} slots)`;
    }
    return `${duoClicks} ${duoClicks === 1 ? 'click' : 'clicks'}`;
  }
  if (duoClicks < soloClicks) {
    return `${duoClicks} duo / ${soloClicks} solo`;
  }
  return `${soloClicks} ${soloClicks === 1 ? 'click' : 'clicks'}`;
}

export function generateRoomCode(): string {
  const chars = 'abcdefghjkmnpqrstuvwxyz23456789';
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code;
}

export function extractRoomCode(input: string): string {
  let trimmed = input.trim();
  if (!trimmed) return '';

  if (trimmed.includes('room=')) {
    try {
      const parsed = new URL(
        trimmed.startsWith('http') ? trimmed : `https://example.com/${trimmed.replace(/^\/+/, '')}`
      );
      const fromParam = parsed.searchParams.get('room');
      if (fromParam) trimmed = fromParam;
    } catch {
      const match = trimmed.match(/room=([a-zA-Z0-9_-]+)/);
      if (match?.[1]) trimmed = match[1];
    }
  }

  return trimmed
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '')
    .slice(0, 24);
}
