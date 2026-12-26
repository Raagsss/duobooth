import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  ArrowUpDown,
  Check,
  Copy,
  Download,
  RotateCcw,
  Upload,
  X,
} from 'lucide-react';
import {
  ACCENT_OPTIONS,
  BORDER_OPTIONS,
  CORNER_OPTIONS,
  CUT_COUNT_OPTIONS,
  FILTER_OPTIONS,
  FRAME_LIST,
  FRAME_PALETTES,
  PATTERN_OPTIONS,
  SEAM_OPTIONS,
  STAMP_FONT_OPTIONS,
  getAudienceLabel,
  getTemplateAudience,
  getTemplateClickLabel,
  isTemplateCompatible,
  type CustomTemplate,
  type StudioOptions,
} from '../types/booth';
import { renderStripToCanvas } from '../utils/stripRenderer';

type StudioTab = 'template' | 'style' | 'finish';

interface StudioViewProps {
  roomId: string;
  isSolo: boolean;
  isAdmin: boolean;
  localFrames: string[];
  partnerFrames: string[];
  localOnLeft: boolean;
  options: StudioOptions;
  customTemplates: CustomTemplate[];
  onChangeOptions: (next: Partial<StudioOptions>) => void;
  onOpenTemplateManager: () => void;
  onRetake: () => void;
  onLeaveRoom: () => void;
}

function SegmentedRow<T extends string | number>({
  items,
  value,
  onChange,
  colsClass,
}: {
  items: { id: T; label: string }[];
  value: T;
  onChange: (next: T) => void;
  colsClass: string;
}) {
  return (
    <div className={`grid gap-1 rounded-[10px] bg-[var(--surface-muted)] p-1 ${colsClass}`}>
      {items.map((item) => {
        const active = value === item.id;
        return (
          <button
            key={String(item.id)}
            type="button"
            onClick={() => onChange(item.id)}
            aria-pressed={active}
            className={`h-10 cursor-pointer whitespace-nowrap rounded-[7px] px-1 text-[12px] font-medium transition-colors duration-150 sm:h-9 ${
              active
                ? 'bg-[var(--surface)] text-[var(--ink)] shadow-[0_1px_2px_rgba(0,0,0,0.06)]'
                : 'text-[var(--muted)] hover:text-[var(--ink)]'
            }`}
          >
            {item.label}
          </button>
        );
      })}
    </div>
  );
}

export function StudioView({
  roomId,
  isSolo,
  isAdmin,
  localFrames,
  partnerFrames,
  localOnLeft,
  options,
  customTemplates,
  onChangeOptions,
  onOpenTemplateManager,
  onRetake,
  onLeaveRoom,
}: StudioViewProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [dimensions, setDimensions] = useState<{ w: number; h: number } | null>(null);
  const [rendering, setRendering] = useState(true);
  const [activeTab, setActiveTab] = useState<StudioTab>('template');
  const [copiedImage, setCopiedImage] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [downloaded, setDownloaded] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [savePreviewUrl, setSavePreviewUrl] = useState<string | null>(null);

  const compatibleTemplates = useMemo(
    () => customTemplates.filter((tpl) => isTemplateCompatible(tpl, isSolo)),
    [customTemplates, isSolo]
  );

  const activeCustomTemplate = useMemo(
    () =>
      options.layout === 'custom' && options.customTemplateId
        ? customTemplates.find((t) => t.id === options.customTemplateId) ?? null
        : null,
    [options.layout, options.customTemplateId, customTemplates]
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let active = true;
    setRendering(true);
    setDownloadError(null);
    renderStripToCanvas(
      canvas,
      localFrames,
      partnerFrames,
      localOnLeft,
      options,
      activeCustomTemplate,
      isSolo
    )
      .then(() => {
        if (active && canvas.width > 0 && canvas.height > 0) {
          setDimensions({ w: canvas.width, h: canvas.height });
        }
      })
      .catch((err) => {
        if (active) {
          console.error('Strip render error:', err);
          setDownloadError('Could not render your strip. Try switching templates or retaking.');
        }
      })
      .finally(() => {
        if (active) setRendering(false);
      });
    return () => {
      active = false;
    };
  }, [localFrames, partnerFrames, localOnLeft, options, activeCustomTemplate, isSolo]);

  useEffect(() => {
    return () => {
      if (savePreviewUrl && savePreviewUrl.startsWith('blob:')) {
        URL.revokeObjectURL(savePreviewUrl);
      }
    };
  }, [savePreviewUrl]);

  const exportCanvasBlob = (canvas: HTMLCanvasElement): Promise<Blob | null> =>
    new Promise((resolve, reject) => {
      try {
        canvas.toBlob((blob) => resolve(blob), 'image/png');
      } catch (err) {
        reject(err);
      }
    });

  const getExportFilename = () => {
    const raw = `${isSolo ? 'solo' : 'duo'}-booth-${options.layout}-${roomId || 'strip'}`;
    return `${raw.replace(/[^a-zA-Z0-9_-]/g, '-')}.png`;
  };

  const triggerBlobDownload = (url: string, filename: string) => {
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.rel = 'noopener';
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const handleDownload = async () => {
    const canvas = canvasRef.current;
    if (!canvas || downloading) return;
    if (canvas.width === 0 || canvas.height === 0) {
      setDownloadError('Your strip is still rendering. Wait a second and try again.');
      return;
    }

    setDownloading(true);
    setDownloadError(null);
    const filename = getExportFilename();

    try {
      let blob: Blob | null = null;
      if (typeof canvas.toBlob === 'function') {
        blob = await exportCanvasBlob(canvas);
      }

      if (blob) {
        const objectUrl = URL.createObjectURL(blob);
        triggerBlobDownload(objectUrl, filename);
        window.setTimeout(() => {
          URL.revokeObjectURL(objectUrl);
        }, 15_000);
      } else {
        const dataUrl = canvas.toDataURL('image/png');
        triggerBlobDownload(dataUrl, filename);
      }

      setDownloaded(true);
      window.setTimeout(() => setDownloaded(false), 2200);
    } catch (err) {
      const message =
        err instanceof Error && err.name === 'SecurityError'
          ? 'This template image blocked direct export. Try Copy image or right-click the preview to save.'
          : 'Download failed in this browser. Tap "Open image to save" below and save it directly.';
      setDownloadError(message);
    } finally {
      setDownloading(false);
    }
  };

  const handleOpenSavePreview = async () => {
    const canvas = canvasRef.current;
    if (!canvas || canvas.width === 0 || canvas.height === 0) return;
    try {
      const blob = typeof canvas.toBlob === 'function' ? await exportCanvasBlob(canvas) : null;
      if (blob) {
        const url = URL.createObjectURL(blob);
        setSavePreviewUrl((prev) => {
          if (prev && prev.startsWith('blob:')) URL.revokeObjectURL(prev);
          return url;
        });
      } else {
        setSavePreviewUrl(canvas.toDataURL('image/png'));
      }
    } catch {
      setDownloadError('Could not generate a saveable image. Right-click the strip preview to save.');
    }
  };

  const handleCopyImage = async () => {
    const canvas = canvasRef.current;
    if (!canvas || typeof ClipboardItem === 'undefined' || !navigator.clipboard?.write) return;
    try {
      const blob = await exportCanvasBlob(canvas);
      if (!blob) return;
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      setCopiedImage(true);
      setDownloadError(null);
      window.setTimeout(() => setCopiedImage(false), 1800);
    } catch {
      setDownloadError('Copy is blocked in this browser. Use Download PNG or Open image to save.');
    }
  };

  const canCopyImage =
    typeof window !== 'undefined' &&
    typeof ClipboardItem !== 'undefined' &&
    Boolean(navigator.clipboard?.write);

  const activePalette = FRAME_PALETTES[options.frame];

  return (
    <main className="mx-auto max-w-[1220px] px-4 pt-4 pb-[max(2rem,env(safe-area-inset-bottom))] sm:px-6 sm:py-6 lg:py-8">
      <div className="grid grid-cols-1 items-start gap-6 sm:gap-7 lg:grid-cols-[minmax(0,1fr)_408px] lg:gap-10">
        {/* Left: Sticky Gallery Mat Strip Preview + Quick Bar */}
        <div className="flex flex-col gap-3 lg:sticky lg:top-[84px]">
          <div className="flex min-h-[280px] items-center justify-center rounded-[16px] border border-[var(--border)] bg-[var(--surface-muted)] px-4 py-6 sm:min-h-[420px] sm:px-5 sm:py-9 lg:min-h-[500px] lg:py-10">
            <canvas
              ref={canvasRef}
              className="h-auto max-h-[54dvh] w-auto max-w-full shadow-[0_20px_48px_rgba(17,17,16,0.14)] sm:max-h-[64dvh] lg:max-h-[72dvh]"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 px-1">
            <p className="text-[13px] text-[var(--muted)]">
              <span className="font-medium text-[var(--ink)]">
                {activeCustomTemplate ? activeCustomTemplate.name : 'Standard Strip'}
              </span>
              <span className="mx-2" aria-hidden="true">·</span>
              <span>
                {activeCustomTemplate
                  ? `${activeCustomTemplate.slots.length} slots`
                  : `${options.cutCount} cuts`}
              </span>
              <span className="mx-2" aria-hidden="true">·</span>
              <span>{activePalette.label}</span>
              {dimensions && (
                <>
                  <span className="mx-2 hidden sm:inline" aria-hidden="true">·</span>
                  <span className="font-mono-num hidden sm:inline">
                    {dimensions.w}×{dimensions.h} px
                  </span>
                </>
              )}
            </p>

            {/* Quick canvas flip/reverse controls right where eyes are */}
            <div className="flex items-center gap-2">
              {!isSolo && (
                <button
                  type="button"
                  aria-pressed={options.flipSides}
                  onClick={() => onChangeOptions({ flipSides: !options.flipSides })}
                  className={`inline-flex h-8.5 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full border px-3 text-[12px] font-medium transition-colors duration-150 ${
                    options.flipSides
                      ? 'border-[var(--ink)] bg-[var(--ink)] text-white'
                      : 'border-[var(--border)] bg-[var(--surface)] text-[var(--ink)] hover:border-[var(--ink)]'
                  }`}
                >
                  <ArrowLeftRight className="h-3.5 w-3.5" strokeWidth={1.75} />
                  <span>Swap</span>
                </button>
              )}
              <button
                type="button"
                aria-pressed={options.reverseOrder}
                onClick={() => onChangeOptions({ reverseOrder: !options.reverseOrder })}
                className={`inline-flex h-8.5 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full border px-3 text-[12px] font-medium transition-colors duration-150 ${
                  options.reverseOrder
                    ? 'border-[var(--ink)] bg-[var(--ink)] text-white'
                    : 'border-[var(--border)] bg-[var(--surface)] text-[var(--ink)] hover:border-[var(--ink)]'
                }`}
              >
                <ArrowUpDown className="h-3.5 w-3.5" strokeWidth={1.75} />
                <span>Reverse</span>
              </button>
            </div>
          </div>
        </div>

        {/* Right: Focused 3-Tab Inspector with Pinned Download Footer */}
        <aside className="flex flex-col overflow-hidden rounded-[16px] border border-[var(--border)] bg-[var(--surface)] lg:sticky lg:top-[84px] lg:max-h-[calc(100dvh-112px)]">
          {/* Inspector Header + Primary Tabs */}
          <div className="shrink-0 space-y-4 border-b border-[var(--border)] p-4 pb-3.5 sm:p-5 sm:pb-4">
            <div className="flex items-baseline justify-between gap-2">
              <h2 className="font-display text-[20px] font-semibold tracking-[-0.025em] text-[var(--ink)]">
                Customize strip
              </h2>
              {isAdmin && (
                <button
                  type="button"
                  onClick={onOpenTemplateManager}
                  className="inline-flex h-8 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full bg-[var(--ink)] px-3 text-[12px] font-medium text-white shadow-[0_1px_3px_rgba(17,17,16,0.12)] transition-opacity duration-150 hover:opacity-88 active:scale-[0.98]"
                >
                  <Upload className="h-3.5 w-3.5" strokeWidth={2} />
                  <span>Upload frame</span>
                </button>
              )}
            </div>

            <div className="grid grid-cols-3 gap-1 rounded-[10px] bg-[var(--surface-muted)] p-1" role="tablist" aria-label="Customize sections">
              {([
                { id: 'template', label: 'Template' },
                { id: 'style', label: 'Style' },
                { id: 'finish', label: 'Finish' },
              ] as { id: StudioTab; label: string }[]).map((tab) => {
                const active = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setActiveTab(tab.id)}
                    className={`h-10 cursor-pointer whitespace-nowrap rounded-[7px] text-[13px] font-medium transition-colors duration-150 sm:h-9 ${
                      active
                        ? 'bg-[var(--surface)] text-[var(--ink)] shadow-[0_1px_2px_rgba(0,0,0,0.06)]'
                        : 'text-[var(--muted)] hover:text-[var(--ink)]'
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Scrollable Active Tab Body */}
          <div className="flex-1 space-y-5 overflow-y-auto p-5">
            {activeTab === 'template' && (
              <>
                {/* Uploaded Available Templates */}
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-[12px] font-medium text-[var(--muted)]">
                      {isSolo ? 'Solo' : 'Duo'} templates ({compatibleTemplates.length})
                    </p>
                    {isAdmin && (
                      <button
                        type="button"
                        onClick={onOpenTemplateManager}
                        className="cursor-pointer whitespace-nowrap text-[12px] font-medium text-[var(--ink)] underline-offset-4 hover:underline"
                      >
                        Manage
                      </button>
                    )}
                  </div>
                  {compatibleTemplates.length > 0 ? (
                    <div className="grid grid-cols-3 gap-2">
                      {compatibleTemplates.map((tpl) => {
                        const active =
                          options.layout === 'custom' && options.customTemplateId === tpl.id;
                        return (
                          <button
                            key={tpl.id}
                            type="button"
                            aria-pressed={active}
                            onClick={() =>
                              onChangeOptions({ layout: 'custom', customTemplateId: tpl.id })
                            }
                            className={`flex cursor-pointer flex-col items-center gap-1.5 rounded-[10px] border p-2 text-[11px] font-medium transition-colors duration-150 ${
                              active
                                ? 'border-[var(--ink)] bg-[var(--surface-muted)] text-[var(--ink)]'
                                : 'border-[var(--border)] bg-[var(--bg)] text-[var(--muted)] hover:border-[var(--border-strong)] hover:text-[var(--ink)]'
                            }`}
                          >
                            <img
                              src={tpl.imageUrl}
                              alt={tpl.name}
                              loading="lazy"
                              decoding="async"
                              referrerPolicy="no-referrer"
                              className="h-[72px] w-full rounded-[4px] bg-white object-contain"
                            />
                            <span className="w-full truncate text-center">{tpl.name}</span>
                            <span className="font-mono-num text-[10px] text-[var(--muted)]">
                              {getAudienceLabel(getTemplateAudience(tpl))} ·{' '}
                              {getTemplateClickLabel(tpl, isSolo)}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  ) : isAdmin ? (
                    <button
                      type="button"
                      onClick={onOpenTemplateManager}
                      className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-[10px] border border-dashed border-[var(--ink)]/40 bg-[var(--surface)] px-3 py-5 text-[12px] font-medium text-[var(--ink)] transition-colors duration-150 hover:border-[var(--ink)] hover:bg-[var(--surface-muted)]"
                    >
                      <Upload className="h-3.5 w-3.5" strokeWidth={1.9} />
                      <span>Upload {isSolo ? 'solo' : 'duo'} template</span>
                    </button>
                  ) : (
                    <p className="rounded-[10px] border border-[var(--border)] bg-[var(--bg)] px-3 py-4 text-center text-[12px] text-[var(--muted)]">
                      No {isSolo ? 'solo' : 'duo'} templates published yet.
                    </p>
                  )}
                </div>

                {/* Cuts Shown */}
                <div className="space-y-1.5 border-t border-[var(--border)] pt-5">
                  <p className="text-[12px] font-medium text-[var(--muted)]">Photos shown</p>
                  {activeCustomTemplate ? (
                    <p className="text-[12px] text-[var(--muted)]">
                      Using all {activeCustomTemplate.slots.length} slots in this uploaded template.
                    </p>
                  ) : (
                    <SegmentedRow
                      items={CUT_COUNT_OPTIONS}
                      value={options.cutCount}
                      onChange={(cutCount) => onChangeOptions({ cutCount })}
                      colsClass="grid-cols-3"
                    />
                  )}
                </div>
              </>
            )}

            {activeTab === 'style' && (
              <>
                {/* Paper & Ink Colors */}
                <div className="space-y-2.5">
                  <div className="flex items-baseline justify-between gap-2">
                    <p className="text-[12px] font-medium text-[var(--muted)]">Paper &amp; ink</p>
                    <span className="text-[12px] font-medium text-[var(--ink)]">
                      {activePalette.label}
                    </span>
                  </div>
                  <div className="grid grid-cols-6 gap-2.5">
                    {FRAME_LIST.map((palette) => {
                      const active = options.frame === palette.id;
                      return (
                        <button
                          key={palette.id}
                          type="button"
                          aria-label={palette.label}
                          aria-pressed={active}
                          title={palette.label}
                          onClick={() => onChangeOptions({ frame: palette.id })}
                          style={{ backgroundColor: palette.bg }}
                          className={`aspect-square w-full cursor-pointer rounded-full border border-[var(--border-strong)] transition-transform duration-150 ${
                            active ? 'ring-2 ring-[var(--ink)] ring-offset-2' : 'hover:scale-105'
                          }`}
                        />
                      );
                    })}
                  </div>
                </div>

                {/* Decorations */}
                <div className="space-y-1.5 border-t border-[var(--border)] pt-5">
                  <p className="text-[12px] font-medium text-[var(--muted)]">Decorations</p>
                  <SegmentedRow
                    items={ACCENT_OPTIONS}
                    value={options.accent}
                    onChange={(accent) => onChangeOptions({ accent })}
                    colsClass="grid-cols-3"
                  />
                </div>

                {/* Surface & Texture */}
                <div className="space-y-1.5 border-t border-[var(--border)] pt-5">
                  <p className="text-[12px] font-medium text-[var(--muted)]">Surface &amp; pattern</p>
                  <SegmentedRow
                    items={PATTERN_OPTIONS}
                    value={options.pattern}
                    onChange={(pattern) => onChangeOptions({ pattern })}
                    colsClass="grid-cols-3"
                  />
                </div>

                {/* Cut Corners */}
                <div className="space-y-1.5 border-t border-[var(--border)] pt-5">
                  <p className="text-[12px] font-medium text-[var(--muted)]">Photo corners</p>
                  <SegmentedRow
                    items={CORNER_OPTIONS}
                    value={options.corners}
                    onChange={(corners) => onChangeOptions({ corners })}
                    colsClass="grid-cols-4"
                  />
                </div>

                {/* Center Seam & Border */}
                <div className="grid grid-cols-2 gap-3 border-t border-[var(--border)] pt-5">
                  <div className="space-y-1.5">
                    <p className="text-[12px] font-medium text-[var(--muted)]">Center seam</p>
                    <SegmentedRow
                      items={SEAM_OPTIONS}
                      value={options.seam}
                      onChange={(seam) => onChangeOptions({ seam })}
                      colsClass="grid-cols-3"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <p className="text-[12px] font-medium text-[var(--muted)]">Border</p>
                    <SegmentedRow
                      items={BORDER_OPTIONS}
                      value={options.borderWeight}
                      onChange={(borderWeight) => onChangeOptions({ borderWeight })}
                      colsClass="grid-cols-3"
                    />
                  </div>
                </div>
              </>
            )}

            {activeTab === 'finish' && (
              <>
                {/* Film Tone & Optics */}
                <div className="space-y-3">
                  <p className="text-[12px] font-medium text-[var(--muted)]">Color filter</p>
                  <SegmentedRow
                    items={FILTER_OPTIONS}
                    value={options.filter}
                    onChange={(filter) => onChangeOptions({ filter })}
                    colsClass="grid-cols-3"
                  />

                  <div className="flex flex-wrap items-center gap-x-6 gap-y-2 pt-1">
                    <label className="flex cursor-pointer items-center gap-2 text-[13px] text-[var(--ink)]">
                      <input
                        type="checkbox"
                        checked={options.grain}
                        onChange={(e) => onChangeOptions({ grain: e.target.checked })}
                        className="h-4 w-4 cursor-pointer accent-[var(--ink)]"
                      />
                      <span>Film grain</span>
                    </label>

                    <label className="flex cursor-pointer items-center gap-2 text-[13px] text-[var(--ink)]">
                      <input
                        type="checkbox"
                        checked={options.vignette}
                        onChange={(e) => onChangeOptions({ vignette: e.target.checked })}
                        className="h-4 w-4 cursor-pointer accent-[var(--ink)]"
                      />
                      <span>Soft vignette</span>
                    </label>
                  </div>
                </div>

                {/* Caption & Stamp Typography */}
                <div className="space-y-3 border-t border-[var(--border)] pt-5">
                  <p className="text-[12px] font-medium text-[var(--muted)]">Caption font</p>
                  <SegmentedRow
                    items={STAMP_FONT_OPTIONS}
                    value={options.stampFont}
                    onChange={(stampFont) => onChangeOptions({ stampFont })}
                    colsClass="grid-cols-5"
                  />

                  <div className="space-y-2.5 pt-1">
                    <div className="space-y-1">
                      <label htmlFor="strip-caption-input" className="text-[12px] text-[var(--muted)]">
                        Main caption
                      </label>
                      <input
                        id="strip-caption-input"
                        type="text"
                        maxLength={32}
                        value={options.caption}
                        onChange={(e) => onChangeOptions({ caption: e.target.value })}
                        placeholder="DUO BOOTH"
                        className="h-10 w-full rounded-[10px] border border-[var(--border)] bg-[var(--bg)] px-3.5 text-[14px] text-[var(--ink)] placeholder:text-[var(--muted)] transition-colors duration-150 focus:border-[var(--ink)] focus:outline-none"
                      />
                    </div>

                    <div className="space-y-1">
                      <label htmlFor="strip-subtitle-input" className="text-[12px] text-[var(--muted)]">
                        Subtitle or city (optional)
                      </label>
                      <input
                        id="strip-subtitle-input"
                        type="text"
                        maxLength={28}
                        value={options.subtitle}
                        onChange={(e) => onChangeOptions({ subtitle: e.target.value })}
                        placeholder="e.g. Late night · Tokyo"
                        className="h-10 w-full rounded-[10px] border border-[var(--border)] bg-[var(--bg)] px-3.5 text-[14px] text-[var(--ink)] placeholder:text-[var(--muted)] transition-colors duration-150 focus:border-[var(--ink)] focus:outline-none"
                      />
                    </div>
                  </div>

                  <label className="flex cursor-pointer items-center gap-2 pt-0.5 text-[13px] text-[var(--ink)]">
                    <input
                      type="checkbox"
                      checked={options.showDate}
                      onChange={(e) => onChangeOptions({ showDate: e.target.checked })}
                      className="h-4 w-4 cursor-pointer accent-[var(--ink)]"
                    />
                    <span>Show today&apos;s date</span>
                  </label>
                </div>
              </>
            )}
          </div>

          {/* Always-Visible Pinned Export Actions */}
          <div className="shrink-0 space-y-2.5 border-t border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  void handleDownload();
                }}
                disabled={downloading || (rendering && !dimensions)}
                className="inline-flex h-11 flex-1 cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-full bg-[var(--ink)] px-5 text-[14px] font-medium text-white transition-opacity duration-150 hover:opacity-88 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-55"
              >
                {downloaded ? (
                  <>
                    <Check className="h-4 w-4" strokeWidth={2} />
                    <span>Saved PNG</span>
                  </>
                ) : (
                  <>
                    <Download className="h-4 w-4" strokeWidth={1.75} />
                    <span>
                      {downloading
                        ? 'Saving…'
                        : rendering && !dimensions
                          ? 'Preparing…'
                          : 'Download PNG'}
                    </span>
                  </>
                )}
              </button>

              {canCopyImage && (
                <button
                  type="button"
                  onClick={() => {
                    void handleCopyImage();
                  }}
                  aria-label={copiedImage ? 'Image copied' : 'Copy image'}
                  title={copiedImage ? 'Copied to clipboard' : 'Copy image to clipboard'}
                  className="inline-flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface)] text-[var(--ink)] transition-colors duration-150 hover:border-[var(--ink)] active:scale-[0.98]"
                >
                  {copiedImage ? (
                    <Check className="h-4 w-4 text-[var(--accent-live)]" strokeWidth={2} />
                  ) : (
                    <Copy className="h-4 w-4" strokeWidth={1.75} />
                  )}
                </button>
              )}
            </div>

            {downloadError && (
              <div role="alert" className="space-y-1.5 text-[12px] text-[#a3261a]">
                <p>{downloadError}</p>
                <button
                  type="button"
                  onClick={() => {
                    void handleOpenSavePreview();
                  }}
                  className="cursor-pointer font-medium text-[var(--ink)] underline underline-offset-4"
                >
                  Open image to save
                </button>
              </div>
            )}

            <div className="flex items-center justify-between gap-3 pt-0.5">
              <button
                type="button"
                onClick={onRetake}
                className="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap text-[13px] font-medium text-[var(--ink)] hover:underline underline-offset-4"
              >
                <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.75} />
                <span>Shoot again</span>
              </button>

              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => {
                    void handleOpenSavePreview();
                  }}
                  disabled={!dimensions}
                  className="cursor-pointer whitespace-nowrap text-[12px] text-[var(--muted)] transition-colors duration-150 hover:text-[var(--ink)] hover:underline underline-offset-4 disabled:opacity-40"
                >
                  Save preview
                </button>
                <button
                  type="button"
                  onClick={onLeaveRoom}
                  className="cursor-pointer whitespace-nowrap text-[13px] text-[var(--muted)] transition-colors duration-150 hover:text-[var(--ink)] hover:underline underline-offset-4"
                >
                  {isSolo ? 'Exit solo' : 'Leave room'}
                </button>
              </div>
            </div>
          </div>
        </aside>
      </div>

      {/* Fallback Save Modal for mobile/in-app/sandboxed browsers */}
      {savePreviewUrl && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Save photo strip image"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-[2px]"
          onClick={(e) => {
            if (e.target === e.currentTarget) setSavePreviewUrl(null);
          }}
        >
          <div className="flex max-h-[92dvh] w-full max-w-[460px] flex-col gap-4 rounded-[16px] border border-[var(--border)] bg-[var(--surface)] p-4 shadow-[0_24px_64px_rgba(17,17,16,0.28)] sm:p-5">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h3 className="font-display text-[17px] font-semibold text-[var(--ink)]">
                  Save your strip
                </h3>
                <p className="text-[12px] text-[var(--muted)]">
                  Right-click (or long-press on phone) and choose Save Image.
                </p>
              </div>
              <button
                type="button"
                aria-label="Close save preview"
                onClick={() => setSavePreviewUrl(null)}
                className="inline-flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-full border border-[var(--border)] text-[var(--muted)] hover:border-[var(--ink)] hover:text-[var(--ink)]"
              >
                <X className="h-4 w-4" strokeWidth={1.85} />
              </button>
            </div>
            <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto rounded-[12px] bg-[var(--surface-muted)] p-3">
              <img
                src={savePreviewUrl}
                alt="Rendered photo strip ready to save"
                className="h-auto max-h-[68dvh] w-auto max-w-full rounded-[4px] shadow-[0_12px_32px_rgba(17,17,16,0.16)]"
              />
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
