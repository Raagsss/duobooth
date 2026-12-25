import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { ArrowUpRight, CameraOff, ChevronDown, Lock, LogOut, Plus, RefreshCw, Upload, User } from 'lucide-react';
import { FeedbackSection } from './FeedbackSection';
import {
  getAudienceLabel,
  getTemplateAudience,
  getTemplateClickLabel,
  type CustomTemplate,
} from '../types/booth';

const FAQ_ITEMS = [
  {
    q: 'Is Duo Booth free to use without creating an account?',
    a: 'Yes. You can shoot solo or open a private duo room, pick any published template, customize your strip, and download high-resolution PNG files without signing up.',
  },
  {
    q: 'Can I use Duo Booth on mobile phones, laptops, and desktops?',
    a: 'Yes. Duo Booth works directly in modern mobile and desktop browsers over HTTPS, including iPhone, Android, Mac, and Windows devices—even when one person is on a phone and the other is on a laptop.',
  },
  {
    q: 'Are my photos or camera video saved on a server?',
    a: 'Live video streams directly between both browsers via peer-to-peer WebRTC. Photo strips are rendered right inside your browser so your finished PNG stays on your device.',
  },
  {
    q: 'How do I take photos with a long-distance friend or partner?',
    a: 'Tap Create duo room to generate a private invite link, send it to your partner, and wait for both cameras to appear side-by-side. A synchronized countdown snaps both cameras at the same moment.',
  },
] as const;

interface LandingViewProps {
  localStream: MediaStream | null;
  cameraError: string | null;
  roomError: string | null;
  isSignedIn: boolean;
  userEmail?: string | null;
  isAdmin: boolean;
  adminChecking?: boolean;
  adminError: string | null;
  authError?: string | null;
  authBusy?: boolean;
  templates: CustomTemplate[];
  templatesLoading: boolean;
  onCreateRoom: () => void;
  onStartSolo: () => void;
  onStartWithTemplate: (tpl: CustomTemplate) => void;
  onJoinRoom: (codeOrLink: string) => void;
  onRetryCamera: () => void;
  onOpenTemplates: () => void;
  onSignOut?: () => void;
}

export function LandingView({
  localStream,
  cameraError,
  roomError,
  isSignedIn,
  userEmail = null,
  isAdmin,
  adminChecking = false,
  adminError,
  authError = null,
  authBusy = false,
  templates,
  templatesLoading,
  onCreateRoom,
  onStartSolo,
  onStartWithTemplate,
  onJoinRoom,
  onRetryCamera,
  onOpenTemplates,
  onSignOut,
}: LandingViewProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [joinInput, setJoinInput] = useState('');
  const [templateFilter, setTemplateFilter] = useState<'all' | 'solo' | 'duo'>('all');

  const filteredTemplates = useMemo(() => {
    if (templateFilter === 'all') return templates;
    return templates.filter((tpl) => {
      const aud = getTemplateAudience(tpl);
      return aud === 'both' || aud === templateFilter;
    });
  }, [templates, templateFilter]);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    if (localStream) {
      el.srcObject = localStream;
      el.play().catch(() => {});
    } else {
      el.srcObject = null;
    }
  }, [localStream]);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!joinInput.trim()) return;
    onJoinRoom(joinInput);
  };

  return (
    <main className="mx-auto max-w-[1220px] px-4 pb-[max(3.5rem,env(safe-area-inset-bottom))] sm:px-6 sm:pb-20">
      {/* Split Hero */}
      <section
        aria-label="Start Duo Booth"
        className="grid grid-cols-1 items-stretch gap-8 pt-7 pb-12 sm:gap-10 sm:pt-10 sm:pb-16 lg:grid-cols-12 lg:gap-12 lg:pt-11 lg:pb-20 xl:gap-14"
      >
        <div className="flex flex-col justify-between lg:col-span-7 lg:py-3">
          <div className="space-y-5 sm:space-y-6">
            <p className="text-[13px] text-[var(--muted)]">
              <span>Live photobooth</span>
              <span className="mx-2" aria-hidden="true">
                ·
              </span>
              <span>No signup or download</span>
            </p>

            <h1 className="font-display max-w-[14ch] text-[clamp(2.2rem,4.5vw,3.9rem)] font-semibold leading-[1.06] tracking-[-0.035em] text-[var(--ink)]">
              Shoot solo or together.
            </h1>

            <p className="max-w-[46ch] text-[15px] leading-[1.65] text-[var(--muted)] sm:text-[16px]">
              Make your own photo strip right now, or open a private room and send the invite link to shoot side-by-side with a friend.
            </p>

            <div className="flex flex-col gap-3 pt-2 sm:flex-row sm:flex-wrap sm:items-center">
              <button
                type="button"
                onClick={onStartSolo}
                className="inline-flex h-12 cursor-pointer items-center justify-center gap-2 whitespace-nowrap shrink-0 rounded-full bg-[var(--ink)] px-6 text-[14px] font-medium text-white transition-opacity duration-150 hover:opacity-88 active:scale-[0.98]"
              >
                <User className="h-4 w-4" strokeWidth={2} />
                <span>Solo booth</span>
              </button>

              <button
                type="button"
                onClick={onCreateRoom}
                className="inline-flex h-12 cursor-pointer items-center justify-center whitespace-nowrap shrink-0 rounded-full border border-[var(--ink)] bg-[var(--surface)] px-6 text-[14px] font-medium text-[var(--ink)] transition-colors duration-150 hover:bg-[var(--ink)] hover:text-white active:scale-[0.98]"
              >
                Create duo room
              </button>

              <form onSubmit={handleSubmit} className="flex w-full items-center gap-2 sm:w-auto">
                <label htmlFor="join-code-input" className="sr-only">
                  Room code or invite link
                </label>
                <input
                  id="join-code-input"
                  type="text"
                  value={joinInput}
                  onChange={(e) => setJoinInput(e.target.value)}
                  placeholder="Room code or invite link"
                  maxLength={120}
                  autoComplete="off"
                  className="h-12 min-w-0 flex-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 text-[14px] text-[var(--ink)] placeholder:text-[var(--muted)] transition-colors duration-150 focus:border-[var(--ink)] focus:outline-none sm:w-[220px] sm:flex-none"
                />
                <button
                  type="submit"
                  disabled={!joinInput.trim()}
                  className="h-12 cursor-pointer whitespace-nowrap shrink-0 rounded-full border border-[var(--border)] bg-[var(--surface)] px-5 text-[14px] font-medium text-[var(--ink)] transition-colors duration-150 hover:border-[var(--ink)] active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-45"
                >
                  Join
                </button>
              </form>
            </div>

            {roomError && (
              <p role="alert" className="text-[13px] font-medium text-[#a3261a]">
                {roomError}
              </p>
            )}

            <div className="flex flex-wrap items-center gap-3 pt-1">
              {isAdmin ? (
                <>
                  <span className="text-[13px] text-[var(--muted)]">
                    Signed in{userEmail ? ` as ${userEmail}` : ''} · Admin
                  </span>
                  <button
                    type="button"
                    onClick={onOpenTemplates}
                    className="inline-flex h-10 cursor-pointer items-center gap-2 whitespace-nowrap rounded-full border border-[var(--ink)] bg-[var(--surface)] px-4 text-[13px] font-medium text-[var(--ink)] shadow-[0_1px_2px_rgba(17,17,16,0.06)] transition-colors duration-150 hover:bg-[var(--ink)] hover:text-white active:scale-[0.98]"
                  >
                    <Upload className="h-3.5 w-3.5" strokeWidth={2} />
                    <span>Add template</span>
                  </button>
                  {onSignOut && (
                    <button
                      type="button"
                      disabled={authBusy}
                      onClick={onSignOut}
                      className="inline-flex h-10 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 text-[13px] font-medium text-[var(--muted)] transition-colors duration-150 hover:border-[var(--ink)] hover:text-[var(--ink)] disabled:opacity-50 md:hidden"
                    >
                      <LogOut className="h-3.5 w-3.5" strokeWidth={1.75} />
                      <span>Sign out</span>
                    </button>
                  )}
                </>
              ) : isSignedIn ? (
                <div className="flex flex-wrap items-center gap-3">
                  <span className="text-[13px] text-[var(--muted)]">
                    Signed in{userEmail ? ` as ${userEmail}` : ''} ·{' '}
                    {adminChecking
                      ? 'Checking admin access…'
                      : adminError
                        ? adminError
                        : 'Standard access'}
                  </span>
                  <button
                    type="button"
                    onClick={onOpenTemplates}
                    className="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap text-[13px] font-medium text-[var(--ink)] underline-offset-4 hover:underline"
                  >
                    <Lock className="h-3.5 w-3.5" strokeWidth={1.75} />
                    <span>{adminError ? 'Check access' : 'Account'}</span>
                  </button>
                  {onSignOut && (
                    <button
                      type="button"
                      disabled={authBusy}
                      onClick={onSignOut}
                      className="inline-flex h-9 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 text-[13px] font-medium text-[var(--muted)] transition-colors duration-150 hover:border-[var(--ink)] hover:text-[var(--ink)] disabled:opacity-50 md:hidden"
                    >
                      <LogOut className="h-3.5 w-3.5" strokeWidth={1.75} />
                      <span>Sign out</span>
                    </button>
                  )}
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={onOpenTemplates}
                    className="inline-flex h-9 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 text-[13px] font-medium text-[var(--ink)] transition-colors duration-150 hover:border-[var(--ink)]"
                  >
                    <Lock className="h-3.5 w-3.5" strokeWidth={1.75} />
                    <span>Sign in · Admin</span>
                  </button>
                  {authError && (
                    <span role="alert" className="max-w-[52ch] text-[12px] font-medium text-[#b42318]">
                      {authError}
                    </span>
                  )}
                </div>
              )}
            </div>
          </div>

          <div className="mt-10 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-[var(--border)] pt-6 text-[13px] text-[var(--muted)]">
            <span>Solo or duo mode</span>
            <span aria-hidden="true">·</span>
            <span>Synced countdown</span>
            <span aria-hidden="true">·</span>
            <span>High-res PNG export</span>
          </div>
        </div>

        {/* Right Column: Live 5:7 Portrait Viewfinder */}
        <div className="flex items-stretch justify-center lg:col-span-5 lg:justify-end">
          <div className="relative aspect-[5/7] w-full max-w-[340px] overflow-hidden rounded-[16px] border border-[var(--border)] bg-[var(--darkroom)] sm:max-w-[380px] lg:aspect-auto lg:min-h-[430px] lg:max-h-[540px] lg:w-full lg:max-w-none xl:min-h-[490px] xl:max-h-[600px]">
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted
              className={`h-full w-full scale-x-[-1] object-cover transition-opacity duration-200 ${
                localStream ? 'opacity-100' : 'opacity-0'
              }`}
            />

            {/* Minimal viewfinder corner hairlines */}
            <div aria-hidden="true" className="pointer-events-none absolute inset-4">
              <span className="absolute left-0 top-0 h-5 w-5 border-l border-t border-white/40" />
              <span className="absolute right-0 top-0 h-5 w-5 border-r border-t border-white/40" />
              <span className="absolute bottom-0 left-0 h-5 w-5 border-b border-l border-white/40" />
              <span className="absolute bottom-0 right-0 h-5 w-5 border-b border-r border-white/40" />
            </div>

            {!localStream && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 px-8 text-center">
                <CameraOff className="h-6 w-6 text-white/50" strokeWidth={1.5} />
                <div className="space-y-1.5">
                  <p className="text-[14px] font-medium text-white">
                    {cameraError ? 'Camera unavailable' : 'Turning on camera preview'}
                  </p>
                  <p className="max-w-[26ch] text-[13px] leading-relaxed text-white/60">
                    {cameraError ??
                      'Allow camera access in your browser to preview your half of the frame.'}
                  </p>
                </div>
                {cameraError && (
                  <button
                    type="button"
                    onClick={onRetryCamera}
                    className="mt-1 inline-flex h-10 cursor-pointer items-center gap-2 rounded-full border border-white/25 px-4 text-[13px] font-medium text-white transition-colors duration-150 hover:border-white/60"
                  >
                    <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.75} />
                    <span>Retry camera</span>
                  </button>
                )}
              </div>
            )}

            <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/75 via-black/30 to-transparent px-5 pb-4 pt-12">
              <p className="font-mono-num text-[12px] tracking-[0.02em] text-white/90">
                Your camera preview · 5:7 crop
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* How it works — airy hairline editorial row */}
      <section
        id="how-it-works"
        aria-label="How it works"
        className="border-t border-[var(--border)] py-14 sm:py-16 lg:py-20"
      >
        <div className="grid grid-cols-1 gap-8 sm:gap-10 md:grid-cols-3 md:gap-12">
          <div className="space-y-2.5">
            <p className="font-mono-num text-[12px] text-[var(--muted)]">01.</p>
            <h2 className="font-display text-[20px] font-semibold tracking-[-0.02em] text-[var(--ink)]">
              Create a room
            </h2>
            <p className="text-[15px] leading-[1.6] text-[var(--muted)]">
              Start a private booth with a short six-character code. Pick any built-in or uploaded template.
            </p>
          </div>

          <div className="space-y-2.5">
            <p className="font-mono-num text-[12px] text-[var(--muted)]">02.</p>
            <h2 className="font-display text-[20px] font-semibold tracking-[-0.02em] text-[var(--ink)]">
              Invite your partner
            </h2>
            <p className="text-[15px] leading-[1.6] text-[var(--muted)]">
              Send the link over text on phone or laptop. Both cameras appear side-by-side live.
            </p>
          </div>

          <div className="space-y-2.5">
            <p className="font-mono-num text-[12px] text-[var(--muted)]">03.</p>
            <h2 className="font-display text-[20px] font-semibold tracking-[-0.02em] text-[var(--ink)]">
              Snap &amp; customize
            </h2>
            <p className="text-[15px] leading-[1.6] text-[var(--muted)]">
              One shared countdown snaps both cameras together, then style colors, borders, and captions before downloading.
            </p>
          </div>
        </div>
      </section>

      {/* Strip Templates — dynamically populated from uploaded images */}
      <section
        id="formats"
        aria-labelledby="templates-heading"
        className="border-t border-[var(--border)] py-14 sm:py-16 lg:py-20"
      >
        <div className="mb-8 flex flex-col gap-4 sm:mb-10 md:flex-row md:items-end md:justify-between">
          <div>
            <h2
              id="templates-heading"
              className="font-display text-[26px] font-semibold tracking-[-0.025em] text-[var(--ink)] sm:text-[28px]"
            >
              Templates
            </h2>
            <p className="mt-2 text-[15px] text-[var(--muted)]">
              {templates.length > 0
                ? 'Filter by solo or duo, or click any frame to jump straight into the right booth.'
                : isAdmin
                  ? 'Upload PNG, JPEG, or WebP frames to publish them permanently for all users.'
                  : 'Templates added by the admin will appear here for everyone.'}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-4 text-[13px] text-[var(--muted)]">
            {templates.length > 0 && (
              <div
                className="flex items-center gap-1 rounded-[10px] bg-[var(--surface-muted)] p-1"
                role="tablist"
                aria-label="Filter templates by booth mode"
              >
                {(
                  [
                    { id: 'all', label: 'All' },
                    { id: 'solo', label: 'Solo' },
                    { id: 'duo', label: 'Duo' },
                  ] as const
                ).map((tab) => {
                  const active = templateFilter === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => setTemplateFilter(tab.id)}
                      className={`h-8 cursor-pointer whitespace-nowrap rounded-[7px] px-3 text-[12px] font-medium transition-colors duration-150 ${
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
            )}
            <p className="whitespace-nowrap">
              <span>
                {filteredTemplates.length} {filteredTemplates.length === 1 ? 'template' : 'templates'}
              </span>
            </p>
            {isAdmin ? (
              <button
                type="button"
                onClick={onOpenTemplates}
                className="inline-flex h-10 cursor-pointer items-center gap-2 whitespace-nowrap rounded-full bg-[var(--ink)] px-5 text-[13px] font-medium text-white shadow-[0_2px_10px_rgba(17,17,16,0.16)] transition-all duration-150 hover:opacity-88 active:scale-[0.98]"
              >
                <Upload className="h-3.5 w-3.5" strokeWidth={2} />
                <span>Add template</span>
              </button>
            ) : isSignedIn && adminError ? (
              <button
                type="button"
                onClick={onOpenTemplates}
                className="inline-flex h-10 cursor-pointer items-center gap-2 whitespace-nowrap rounded-full border border-[var(--border-strong)] bg-[var(--surface)] px-4 text-[13px] font-medium text-[var(--ink)] transition-colors duration-150 hover:border-[var(--ink)]"
              >
                <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.85} />
                <span>Check admin access</span>
              </button>
            ) : null}
          </div>
        </div>

        {templatesLoading && templates.length === 0 ? (
          <div className="grid grid-cols-1 gap-7 sm:grid-cols-2 lg:grid-cols-3">
            {[0, 1, 2].map((idx) => (
              <div key={idx} className="flex flex-col gap-3">
                <div className="h-[248px] w-full animate-pulse rounded-[14px] bg-[var(--surface-muted)]" />
                <div className="h-4 w-1/2 animate-pulse rounded bg-[var(--surface-muted)]" />
              </div>
            ))}
          </div>
        ) : templates.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-[16px] border border-dashed border-[var(--border-strong)] bg-[var(--surface)] px-6 py-16 text-center">
            <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--bg)] text-[var(--ink)]">
              {isAdmin ? (
                <Upload className="h-5 w-5" strokeWidth={1.75} />
              ) : (
                <Lock className="h-5 w-5" strokeWidth={1.75} />
              )}
            </div>
            <h3 className="font-display text-[20px] font-semibold tracking-[-0.02em] text-[var(--ink)]">
              No templates published yet
            </h3>
            <p className="mt-2 max-w-[44ch] text-[14px] leading-relaxed text-[var(--muted)]">
              {isAdmin
                ? 'Add PNG, JPEG, or WebP frame images using the Template Converter. They save permanently to the cloud for every visitor.'
                : 'You can still shoot a classic photo strip right now. Admin-added frames will show up here automatically.'}
            </p>
            <button
              type="button"
              onClick={onOpenTemplates}
              className="mt-6 inline-flex h-11 cursor-pointer items-center gap-2 whitespace-nowrap rounded-full bg-[var(--ink)] px-6 text-[14px] font-medium text-white shadow-[0_2px_10px_rgba(17,17,16,0.16)] transition-opacity duration-150 hover:opacity-88 active:scale-[0.98]"
            >
              {isAdmin ? (
                <>
                  <Upload className="h-4 w-4" strokeWidth={2} />
                  <span>Upload your own</span>
                </>
              ) : (
                <>
                  <Lock className="h-4 w-4" strokeWidth={2} />
                  <span>Admin sign in</span>
                </>
              )}
            </button>
          </div>
        ) : filteredTemplates.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-[14px] border border-[var(--border)] bg-[var(--surface)] px-6 py-12 text-center">
            <p className="text-[14px] text-[var(--muted)]">
              No {templateFilter} templates published yet.
            </p>
            <button
              type="button"
              onClick={() => setTemplateFilter('all')}
              className="mt-3 cursor-pointer text-[13px] font-medium text-[var(--ink)] underline-offset-4 hover:underline"
            >
              Show all templates
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3 xl:gap-8">
            {filteredTemplates.map((tpl) => {
              const aud = getTemplateAudience(tpl);
              return (
                <button
                  key={tpl.id}
                  type="button"
                  onClick={() => onStartWithTemplate(tpl)}
                  className="group flex cursor-pointer flex-col gap-3.5 text-left focus-visible:rounded-[14px] sm:gap-4"
                >
                  <div className="relative flex h-[250px] w-full items-center justify-center rounded-[14px] border border-transparent bg-[var(--surface-muted)] p-4 transition-colors duration-150 group-hover:border-[var(--border-strong)] group-hover:bg-[var(--surface)] sm:h-[280px] sm:p-5">
                    <img
                      src={tpl.imageUrl}
                      alt={`${tpl.name} — ${getAudienceLabel(aud)} photo strip template`}
                      loading="lazy"
                      decoding="async"
                      referrerPolicy="no-referrer"
                      className="h-full w-auto max-w-full rounded-[4px] object-contain shadow-[0_10px_24px_rgba(17,17,16,0.12)] transition-transform duration-200 group-hover:-translate-y-1"
                    />
                    <span
                      aria-hidden="true"
                      className="absolute right-3.5 top-3.5 flex h-8 w-8 items-center justify-center rounded-full bg-[var(--surface)] text-[var(--ink)] opacity-0 shadow-sm transition-opacity duration-150 group-hover:opacity-100"
                    >
                      <ArrowUpRight className="h-4 w-4" strokeWidth={1.75} />
                    </span>
                  </div>
                  <div className="space-y-1 px-0.5">
                    <div className="flex items-baseline justify-between gap-3">
                      <h3 className="font-display truncate text-[16px] font-semibold text-[var(--ink)] underline-offset-4 group-hover:underline">
                        {tpl.name}
                      </h3>
                      <span className="shrink-0 whitespace-nowrap text-[12px] text-[var(--muted)]">
                        {getAudienceLabel(aud)}
                        <span className="mx-1.5" aria-hidden="true">·</span>
                        {getTemplateClickLabel(tpl)}
                      </span>
                    </div>
                  </div>
                </button>
              );
            })}
            {isAdmin && (
              <button
                type="button"
                onClick={onOpenTemplates}
                className="group flex cursor-pointer flex-col gap-4 text-left focus-visible:rounded-[14px]"
              >
                <div className="flex h-[280px] w-full flex-col items-center justify-center gap-3 rounded-[14px] border border-dashed border-[var(--border-strong)] bg-[var(--surface)] p-5 text-[var(--muted)] transition-colors duration-150 group-hover:border-[var(--ink)] group-hover:bg-[var(--surface-muted)] group-hover:text-[var(--ink)]">
                  <div className="flex h-12 w-12 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--bg)] transition-colors duration-150 group-hover:border-[var(--ink)]">
                    <Plus className="h-5 w-5" strokeWidth={1.85} />
                  </div>
                  <span className="font-display text-[15px] font-semibold">Add new template</span>
                  <span className="text-[12px]">PNG, JPEG, or WebP frame</span>
                </div>
                <div className="space-y-1 px-0.5">
                  <div className="flex items-baseline justify-between gap-3">
                    <h3 className="font-display text-[16px] font-semibold text-[var(--ink)] underline-offset-4 group-hover:underline">
                      Upload template
                    </h3>
                    <span className="shrink-0 whitespace-nowrap text-[12px] text-[var(--muted)]">
                      Admin
                    </span>
                  </div>
                </div>
              </button>
            )}
          </div>
        )}
      </section>

      {/* Infinite-scrolling User Feedback */}
      <FeedbackSection />

      {/* FAQ — matches FAQPage structured data for rich search snippets */}
      <section
        id="faq"
        aria-labelledby="faq-heading"
        className="border-t border-[var(--border)] py-14 sm:py-16 lg:py-20"
      >
        <div className="grid grid-cols-1 gap-8 lg:grid-cols-12 lg:gap-12">
          <div className="lg:col-span-4">
            <h2
              id="faq-heading"
              className="font-display text-[26px] font-semibold tracking-[-0.025em] text-[var(--ink)] sm:text-[28px]"
            >
              Frequently asked questions
            </h2>
            <p className="mt-2 text-[15px] leading-relaxed text-[var(--muted)]">
              Quick answers about shooting solo, inviting friends, privacy, and devices.
            </p>
          </div>
          <div className="divide-y divide-[var(--border)] border-y border-[var(--border)] lg:col-span-8">
            {FAQ_ITEMS.map((item) => (
              <details key={item.q} className="group py-4 sm:py-5">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-4 text-left text-[15px] font-medium text-[var(--ink)] [&::-webkit-details-marker]:hidden">
                  <span>{item.q}</span>
                  <ChevronDown
                    className="h-4 w-4 shrink-0 text-[var(--muted)] transition-transform duration-150 group-open:rotate-180"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                </summary>
                <p className="mt-2.5 max-w-[65ch] text-[14px] leading-[1.65] text-[var(--muted)]">
                  {item.a}
                </p>
              </details>
            ))}
          </div>
        </div>
      </section>

      {/* Quiet Privacy Footer */}
      <footer
        id="privacy"
        className="flex flex-col gap-2 border-t border-[var(--border)] pt-8 text-[13px] text-[var(--muted)] sm:flex-row sm:items-center sm:justify-between"
      >
        <p className="font-display font-medium text-[var(--ink)]">Duo Booth</p>
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span>Direct peer-to-peer video</span>
          <span aria-hidden="true">·</span>
          <span>No account required</span>
          <span aria-hidden="true">·</span>
          <span>Photos stay in your browser</span>
        </p>
      </footer>
    </main>
  );
}
