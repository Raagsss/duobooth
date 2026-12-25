import { useEffect, useRef } from 'react';
import {
  ArrowLeftRight,
  Camera,
  CameraOff,
  Check,
  Copy,
  PhoneOff,
  RefreshCw,
  Timer,
  Upload,
  User,
  Users,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  getAudienceLabel,
  getTemplateAudience,
  getTemplateClickLabel,
  isTemplateCompatible,
  type CustomTemplate,
  type StudioOptions,
} from '../types/booth';

interface BoothViewProps {
  roomId: string;
  isSolo: boolean;
  isAdmin: boolean;
  inviteUrl: string;
  localOnLeft: boolean;
  localStream: MediaStream | null;
  remoteStream: MediaStream | null;
  partnerConnected: boolean;
  cameraError: string | null;
  timerSeconds: 3 | 5;
  totalShots: number;
  selectedTemplateLabel: string;
  studioOptions: StudioOptions;
  customTemplates: CustomTemplate[];
  ownerId: string;
  shooting: boolean;
  developing: boolean;
  countdown: number | null;
  shotIndex: number;
  flashKey: number;
  muted: boolean;
  copied: boolean;
  reconnecting: boolean;
  onSwapSides: () => void;
  onToggleTimer: () => void;
  onStartShoot: () => void;
  onSwitchToSolo: () => void;
  onInvitePartner: () => void;
  onToggleMute: () => void;
  onCopyLink: () => void;
  onRetryCamera: () => void;
  onReconnect: () => void;
  onLeaveRoom: () => void;
  onSelectCustomTemplate: (tpl: CustomTemplate) => void;
  onOpenTemplateManager: () => void;
}

export function BoothView({
  roomId,
  isSolo,
  isAdmin,
  inviteUrl,
  localOnLeft,
  localStream,
  remoteStream,
  partnerConnected,
  cameraError,
  timerSeconds,
  totalShots,
  selectedTemplateLabel,
  studioOptions,
  customTemplates,
  ownerId,
  shooting,
  developing,
  countdown,
  shotIndex,
  flashKey,
  muted,
  copied,
  reconnecting,
  onSwapSides,
  onToggleTimer,
  onStartShoot,
  onSwitchToSolo,
  onInvitePartner,
  onToggleMute,
  onCopyLink,
  onRetryCamera,
  onReconnect,
  onLeaveRoom,
  onSelectCustomTemplate,
  onOpenTemplateManager,
}: BoothViewProps) {
  const leftVideoRef = useRef<HTMLVideoElement | null>(null);
  const rightVideoRef = useRef<HTMLVideoElement | null>(null);

  const leftStream = isSolo ? localStream : localOnLeft ? localStream : remoteStream;
  const rightStream = localOnLeft ? remoteStream : localStream;

  const compatibleTemplates = customTemplates.filter((tpl) => isTemplateCompatible(tpl, isSolo));

  const canShoot = (isSolo || partnerConnected) && Boolean(localStream) && !shooting && !developing;

  useEffect(() => {
    const el = leftVideoRef.current;
    if (!el) return;
    el.srcObject = leftStream;
    if (leftStream) {
      el.play().catch(() => {});
    }
  }, [leftStream]);

  useEffect(() => {
    const el = rightVideoRef.current;
    if (!el) return;
    el.srcObject = rightStream;
    if (rightStream) {
      el.play().catch(() => {});
    }
  }, [rightStream]);

  // Spacebar shortcut to trigger synced shoot when both cameras are live
  useEffect(() => {
    if (!canShoot) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code !== 'Space') return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON') return;
      e.preventDefault();
      onStartShoot();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [canShoot, onStartShoot]);

  const renderSlotOverlay = (isLocal: boolean, hasStream: boolean) => {
    if (isLocal) {
      if (!hasStream) {
        return (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-[var(--darkroom-slot)] px-6 text-center">
            <CameraOff className="h-5 w-5 text-white/50" strokeWidth={1.5} />
            <div className="space-y-1">
              <p className="text-[14px] font-medium text-white">Camera needed</p>
              <p className="max-w-[24ch] text-[12px] leading-relaxed text-white/60">
                {cameraError ?? 'Allow camera access in your browser to appear here.'}
              </p>
            </div>
            <button
              type="button"
              onClick={onRetryCamera}
              className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-full border border-white/25 px-4 text-[12px] font-medium text-white transition-colors duration-150 hover:border-white/60"
            >
              <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.75} />
              <span>Retry camera</span>
            </button>
          </div>
        );
      }
      return null;
    }

    if (!hasStream) {
      return (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-[var(--darkroom-slot)] px-6 text-center">
          <p className="font-mono-num text-[12px] text-white/55">
            Room {roomId}
          </p>
          <p className="text-[14px] font-medium text-white/95">
            Waiting for your partner
          </p>
          <p className="max-w-[22ch] text-[12px] leading-relaxed text-white/60">
            Share the invite link so both cameras appear side-by-side.
          </p>
          <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              onClick={onCopyLink}
              className="inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full border border-white/30 px-3.5 text-[12px] font-medium text-white transition-colors duration-150 hover:border-white/70"
            >
              {copied ? <Check className="h-3.5 w-3.5 shrink-0" strokeWidth={2} /> : <Copy className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} />}
              <span>{copied ? 'Link copied' : 'Copy link'}</span>
            </button>
            <button
              type="button"
              onClick={onSwitchToSolo}
              className="inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full bg-white px-3.5 text-[12px] font-medium text-[var(--ink)] transition-opacity duration-150 hover:opacity-90"
            >
              <User className="h-3.5 w-3.5 shrink-0" strokeWidth={2} />
              <span>Shoot solo</span>
            </button>
          </div>
        </div>
      );
    }

    return null;
  };

  const shutterLabel = developing
    ? 'Developing strip…'
    : shooting
      ? `Shooting ${shotIndex + 1} of ${totalShots}…`
      : isSolo || partnerConnected
        ? `Take ${totalShots} ${totalShots === 1 ? 'photo' : 'photos'}`
        : 'Waiting for partner';

  return (
    <main className="mx-auto flex w-full max-w-[960px] flex-col items-center gap-4 px-4 pt-4 pb-[max(2rem,env(safe-area-inset-bottom))] sm:gap-5 sm:px-6 sm:py-6 lg:py-8">
      {/* Quiet Status Row */}
      <div className="flex w-full max-w-[780px] flex-wrap items-center justify-between gap-3 text-[13px] text-[var(--muted)]">
        <div className="flex items-center gap-2.5">
          {shooting ? (
            <div className="flex items-center gap-1.5" aria-label={`Shot ${shotIndex + 1} of ${totalShots}`}>
              {Array.from({ length: totalShots }).map((_, i) => (
                <span
                  key={i}
                  className={`h-1.5 rounded-full transition-all duration-200 ${
                    i < shotIndex
                      ? 'w-5 bg-[var(--ink)]'
                      : i === shotIndex
                        ? 'w-7 bg-[var(--accent-shutter)]'
                        : 'w-4 bg-[var(--border-strong)]'
                  }`}
                />
              ))}
              <span className="font-mono-num ml-1.5 text-[var(--ink)]">
                {shotIndex + 1} of {totalShots}
              </span>
            </div>
          ) : (
            <>
              <span className="font-medium text-[var(--ink)]">{selectedTemplateLabel}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono-num">
                {totalShots} {totalShots === 1 ? 'photo' : 'photos'}
              </span>
              <span aria-hidden="true">·</span>
              <span className="font-mono-num">{timerSeconds}s timer</span>
            </>
          )}
        </div>

        <div className="flex items-center gap-2">
          {!isSolo && (
            <button
              type="button"
              onClick={onReconnect}
              disabled={reconnecting || shooting || developing}
              title="Refresh video connection with your partner"
              className="inline-flex h-8 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 text-[12px] font-medium text-[var(--ink)] transition-colors duration-150 hover:border-[var(--ink)] disabled:cursor-not-allowed disabled:opacity-55"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${reconnecting ? 'animate-spin' : ''}`}
                strokeWidth={1.85}
              />
              <span>{reconnecting ? 'Reconnecting…' : 'Reconnect'}</span>
            </button>
          )}
          <button
            type="button"
            onClick={onLeaveRoom}
            className={
              isSolo
                ? 'cursor-pointer whitespace-nowrap text-[13px] text-[var(--muted)] transition-colors duration-150 hover:text-[var(--ink)] hover:underline underline-offset-4'
                : 'inline-flex h-8 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 text-[12px] font-medium text-[var(--muted)] transition-colors duration-150 hover:border-[#b42318] hover:bg-[#fef2f2] hover:text-[#b42318]'
            }
          >
            {!isSolo && <PhoneOff className="h-3.5 w-3.5" strokeWidth={1.85} />}
            <span>{isSolo ? 'Exit solo' : 'Disconnect'}</span>
          </button>
        </div>
      </div>

      {/* Dominant Darkroom Viewfinder (Single full camera in solo mode, split pair in duo mode) */}
      <div
        className={`relative w-full overflow-hidden rounded-[14px] bg-[var(--darkroom)] p-2 shadow-[0_22px_54px_rgba(17,17,16,0.12)] sm:rounded-[16px] sm:p-3.5 ${
          isSolo ? 'max-w-[640px]' : 'max-w-[780px]'
        }`}
      >
        {isSolo ? (
          <div className="relative aspect-[4/3] overflow-hidden rounded-[8px] bg-[var(--darkroom-slot)]">
            <video
              ref={leftVideoRef}
              data-role="local"
              autoPlay
              playsInline
              muted
              className="block h-full w-full scale-x-[-1] object-cover"
            />
            {renderSlotOverlay(true, Boolean(leftStream))}
            {Boolean(leftStream) && (
              <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/70 via-black/25 to-transparent px-3.5 pb-3 pt-10">
                <span className="text-[12px] font-medium text-white/95">You · Solo</span>
              </div>
            )}
          </div>
        ) : (
        <div className="relative grid grid-cols-2 gap-[2px] overflow-hidden rounded-[8px] bg-white/10">
          {/* Left Slot */}
          <div className="relative aspect-[5/7] overflow-hidden bg-[var(--darkroom-slot)]">
            <video
              ref={leftVideoRef}
              data-role={localOnLeft ? 'local' : 'remote'}
              autoPlay
              playsInline
              muted
              className="block h-full w-full scale-x-[-1] object-cover"
            />
            {renderSlotOverlay(localOnLeft, Boolean(leftStream))}
            {Boolean(leftStream) && (
              <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/70 via-black/25 to-transparent px-3.5 pb-3 pt-10">
                <span className="text-[12px] font-medium text-white/95">
                  {localOnLeft ? 'You' : 'Partner'}
                </span>
              </div>
            )}
          </div>

          {/* Right Slot */}
          <div className="relative aspect-[5/7] overflow-hidden bg-[var(--darkroom-slot)]">
            <video
              ref={rightVideoRef}
              data-role={!localOnLeft ? 'local' : 'remote'}
              autoPlay
              playsInline
              muted
              className="block h-full w-full scale-x-[-1] object-cover"
            />
            {renderSlotOverlay(!localOnLeft, Boolean(rightStream))}
            {Boolean(rightStream) && (
              <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/70 via-black/25 to-transparent px-3.5 pb-3 pt-10">
                <span className="text-[12px] font-medium text-white/95">
                  {!localOnLeft ? 'You' : 'Partner'}
                </span>
              </div>
            )}
          </div>
        </div>
        )}

          {/* Synchronized Countdown */}
          {countdown !== null && (
            <div
              key={`${shotIndex}-${countdown}`}
              aria-live="polite"
              className="countdown-pop pointer-events-none absolute inset-0 flex items-center justify-center bg-black/20"
            >
              <span className="font-mono-num text-[clamp(4.2rem,12vw,7.5rem)] font-medium text-white drop-shadow-[0_6px_28px_rgba(0,0,0,0.55)]">
                {countdown}
              </span>
            </div>
          )}

          {/* Developing Overlay */}
          {developing && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/50">
              <p className="text-[15px] font-medium text-white">
                Putting your strip together…
              </p>
            </div>
          )}

          {/* Flash Overlay */}
          {flashKey > 0 && (
            <div
              key={flashKey}
              aria-hidden="true"
              className="flash-active pointer-events-none absolute inset-0 bg-white opacity-0"
            />
          )}
      </div>

      {/* Primary Booth Control Dock */}
      <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1 sm:gap-3">
        {isSolo ? (
          <button
            type="button"
            onClick={onInvitePartner}
            disabled={shooting || developing}
            title="Switch to a shareable duo room for two people"
            className="inline-flex h-11 cursor-pointer items-center gap-2 whitespace-nowrap shrink-0 rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 text-[13px] font-medium text-[var(--ink)] transition-colors duration-150 hover:border-[var(--ink)] disabled:cursor-not-allowed disabled:opacity-45"
          >
            <Users className="h-3.5 w-3.5" strokeWidth={1.75} />
            <span>Add partner</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={onSwapSides}
            disabled={shooting || developing}
            title="Swap who appears on the left and right"
            className="inline-flex h-11 cursor-pointer items-center gap-2 whitespace-nowrap shrink-0 rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 text-[13px] font-medium text-[var(--ink)] transition-colors duration-150 hover:border-[var(--ink)] disabled:cursor-not-allowed disabled:opacity-45"
          >
            <ArrowLeftRight className="h-3.5 w-3.5" strokeWidth={1.75} />
            <span>Swap sides</span>
          </button>
        )}

        <button
          type="button"
          onClick={onStartShoot}
          disabled={!canShoot}
          className="inline-flex h-12 cursor-pointer items-center gap-2.5 whitespace-nowrap shrink-0 rounded-full bg-[var(--ink)] px-7 text-[14px] font-medium text-white transition-opacity duration-150 hover:opacity-88 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40"
        >
          <Camera className="h-4 w-4" strokeWidth={1.85} />
          <span>{shutterLabel}</span>
        </button>

        <button
          type="button"
          onClick={onToggleTimer}
          disabled={shooting || developing}
          title="Switch countdown length"
          className="inline-flex h-11 cursor-pointer items-center gap-2 whitespace-nowrap shrink-0 rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 font-mono-num text-[13px] font-medium text-[var(--ink)] transition-colors duration-150 hover:border-[var(--ink)] disabled:cursor-not-allowed disabled:opacity-45"
        >
          <Timer className="h-3.5 w-3.5" strokeWidth={1.75} />
          <span>{timerSeconds}s</span>
        </button>

        <button
          type="button"
          onClick={onToggleMute}
          aria-label={muted ? 'Unmute shutter sound' : 'Mute shutter sound'}
          title={muted ? 'Sound off' : 'Sound on'}
          className="inline-flex h-11 w-11 cursor-pointer items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface)] text-[var(--ink)] transition-colors duration-150 hover:border-[var(--ink)]"
        >
          {muted ? (
            <VolumeX className="h-4 w-4 text-[var(--muted)]" strokeWidth={1.75} />
          ) : (
            <Volume2 className="h-4 w-4" strokeWidth={1.75} />
          )}
        </button>
      </div>

      {canShoot && (
        <p className="hidden text-[12px] text-[var(--muted)] sm:block">
          {isSolo
            ? 'Press Space anytime when you\u2019re ready.'
            : 'Press Space anytime when you\u2019re both ready.'}
        </p>
      )}

      {/* Prominent Partner Invite Bar while waiting in duo mode */}
      {!isSolo && !partnerConnected && (
        <div className="flex w-full max-w-[560px] flex-col gap-2.5 rounded-[14px] border border-[var(--border)] bg-[var(--surface)] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[12px] font-medium text-[var(--muted)]">
              Send this link to your partner to join this room
            </p>
            <button
              type="button"
              onClick={onSwitchToSolo}
              className="inline-flex cursor-pointer items-center gap-1 whitespace-nowrap text-[12px] font-medium text-[var(--ink)] underline-offset-4 hover:underline"
            >
              <User className="h-3.5 w-3.5" strokeWidth={1.9} />
              <span>Or shoot solo now</span>
            </button>
          </div>
          <div className="flex items-center gap-2">
            <label htmlFor="invite-url-readonly" className="sr-only">
              Shareable invite link
            </label>
            <input
              id="invite-url-readonly"
              type="text"
              readOnly
              value={inviteUrl}
              onFocus={(e) => e.currentTarget.select()}
              className="h-10 min-w-0 flex-1 truncate rounded-[9px] border border-[var(--border)] bg-[var(--bg)] px-3.5 font-mono-num text-[12px] text-[var(--ink)] focus:border-[var(--ink)] focus:outline-none"
            />
            <button
              type="button"
              onClick={onCopyLink}
              className="inline-flex h-10 cursor-pointer items-center gap-1.5 whitespace-nowrap shrink-0 rounded-[9px] bg-[var(--ink)] px-4 text-[13px] font-medium text-white transition-opacity duration-150 hover:opacity-88"
            >
              {copied ? <Check className="h-3.5 w-3.5" strokeWidth={2} /> : <Copy className="h-3.5 w-3.5" strokeWidth={1.75} />}
              <span>{copied ? 'Copied' : 'Copy link'}</span>
            </button>
          </div>
        </div>
      )}

      {/* Scannable Visual Template Selector (syncs photo count with partner!) */}
      <div className="flex w-full max-w-[780px] flex-col gap-3 border-t border-[var(--border)] pt-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-[13px] text-[var(--muted)]">
            <span className="font-medium text-[var(--ink)]">Choose template</span>
            <span className="mx-2" aria-hidden="true">·</span>
            <span>Automatically sets {totalShots} {totalShots === 1 ? 'photo' : 'photos'}</span>
          </p>
          {isAdmin && (
            <button
              type="button"
              disabled={shooting || developing}
              onClick={onOpenTemplateManager}
              className="inline-flex h-9 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full bg-[var(--ink)] px-3.5 text-[12px] font-medium text-white shadow-[0_1px_4px_rgba(17,17,16,0.14)] transition-opacity duration-150 hover:opacity-88 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-45"
            >
              <Upload className="h-3.5 w-3.5" strokeWidth={2} />
              <span>Upload template ({ownerId})</span>
            </button>
          )}
        </div>

        {compatibleTemplates.length > 0 ? (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
            {compatibleTemplates.map((tpl) => {
              const active =
                studioOptions.layout === 'custom' && studioOptions.customTemplateId === tpl.id;
              return (
                <button
                  key={tpl.id}
                  type="button"
                  disabled={shooting || developing}
                  aria-pressed={active}
                  onClick={() => onSelectCustomTemplate(tpl)}
                  className={`flex cursor-pointer flex-col items-start gap-2 rounded-[10px] border p-2.5 text-left transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-45 ${
                    active
                      ? 'border-[var(--ink)] bg-[var(--surface)] shadow-[0_1px_4px_rgba(0,0,0,0.06)]'
                      : 'border-[var(--border)] bg-[var(--bg)] hover:border-[var(--border-strong)] hover:bg-[var(--surface)]'
                  }`}
                >
                  <img
                    src={tpl.imageUrl}
                    alt={tpl.name}
                    loading="lazy"
                    decoding="async"
                    referrerPolicy="no-referrer"
                    className="h-12 w-full rounded-[4px] bg-white object-contain"
                  />
                  <div className="w-full min-w-0">
                    <p className="truncate text-[12px] font-medium text-[var(--ink)]">{tpl.name}</p>
                    <p className="font-mono-num text-[11px] text-[var(--muted)]">
                      {getAudienceLabel(getTemplateAudience(tpl))} ·{' '}
                      {getTemplateClickLabel(tpl, isSolo)}
                    </p>
                  </div>
                </button>
              );
            })}
          </div>
        ) : (
          <div className="flex w-full items-center justify-center rounded-[12px] border border-dashed border-[var(--border-strong)] bg-[var(--surface)] px-4 py-5 text-[13px] text-[var(--muted)]">
            {isAdmin ? (
              <button
                type="button"
                disabled={shooting || developing}
                onClick={onOpenTemplateManager}
                className="inline-flex cursor-pointer items-center gap-2 font-medium text-[var(--ink)] hover:underline underline-offset-4 disabled:opacity-45"
              >
                <Upload className="h-4 w-4" strokeWidth={1.9} />
                <span>
                  No {isSolo ? 'solo' : 'duo'} templates yet — upload a PNG, JPEG, or WebP frame
                </span>
              </button>
            ) : (
              <span>
                No {isSolo ? 'solo' : 'duo'} custom templates published yet — shooting with Standard
                Strip.
              </span>
            )}
          </div>
        )}
      </div>
    </main>
  );
}
