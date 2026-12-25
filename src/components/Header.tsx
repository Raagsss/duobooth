import { Check, Copy, Lock, LogOut, PhoneOff, Upload } from 'lucide-react';
import type { ViewMode } from '../types/booth';

interface HeaderProps {
  view: ViewMode;
  roomId: string | null;
  isSolo: boolean;
  isSignedIn: boolean;
  userEmail?: string | null;
  isAdmin: boolean;
  adminChecking?: boolean;
  partnerConnected: boolean;
  copied: boolean;
  onGoHome: () => void;
  onDisconnectRoom: () => void;
  onCreateRoom: () => void;
  onCopyLink: () => void;
  onOpenTemplates: () => void;
  onSignOut?: () => void;
}

export function Header({
  view,
  roomId,
  isSolo,
  isSignedIn,
  userEmail = null,
  isAdmin,
  adminChecking = false,
  partnerConnected,
  copied,
  onGoHome,
  onDisconnectRoom,
  onCreateRoom,
  onCopyLink,
  onOpenTemplates,
  onSignOut,
}: HeaderProps) {
  const isInSolo = view !== 'landing' && isSolo;
  const isInRoom = view !== 'landing' && !isSolo && Boolean(roomId);

  return (
    <header className="sticky top-0 z-30 w-full border-b border-[var(--border)] bg-[var(--bg)]/95 backdrop-blur-sm">
      <div className="mx-auto flex h-14 max-w-[1220px] items-center justify-between gap-2.5 px-4 sm:h-16 sm:gap-6 sm:px-6">
        {/* Zone 1: Single-element brand wordmark */}
        <button
          type="button"
          onClick={onGoHome}
          className="font-display cursor-pointer whitespace-nowrap shrink-0 text-[16px] font-semibold tracking-[-0.03em] text-[var(--ink)] transition-opacity duration-150 hover:opacity-75 sm:text-[17px]"
        >
          Duo Booth
        </button>

        {/* Zone 2: Navigation links on landing, quiet step & room/solo state inside a session */}
        {isInSolo ? (
          <div className="hidden sm:flex items-center gap-2.5 text-[13px] text-[var(--muted)] whitespace-nowrap shrink-0">
            <span className={view === 'booth' ? 'font-medium text-[var(--ink)]' : ''}>Booth</span>
            <span aria-hidden="true">/</span>
            <span className={view === 'studio' ? 'font-medium text-[var(--ink)]' : ''}>Studio</span>
            <span aria-hidden="true" className="mx-0.5 text-[var(--border-strong)]">·</span>
            <span className="text-[var(--ink)]">Solo</span>
          </div>
        ) : isInRoom ? (
          <div className="hidden sm:flex items-center gap-2 text-[13px] text-[var(--muted)] whitespace-nowrap shrink-0 md:gap-2.5">
            <span className={view === 'booth' ? 'font-medium text-[var(--ink)]' : ''}>Booth</span>
            <span aria-hidden="true">/</span>
            <span className={view === 'studio' ? 'font-medium text-[var(--ink)]' : ''}>Studio</span>
            <span aria-hidden="true" className="mx-0.5 text-[var(--border-strong)]">·</span>
            <span className="font-mono-num text-[var(--ink)]">Room {roomId}</span>
            <span aria-hidden="true" className="hidden md:inline">·</span>
            <span className="hidden items-center gap-1.5 md:inline-flex">
              {partnerConnected && (
                <span
                  aria-hidden="true"
                  className="inline-block h-2 w-2 rounded-full bg-[var(--accent-live)]"
                />
              )}
              <span>{partnerConnected ? 'Connected' : 'Waiting'}</span>
            </span>
          </div>
        ) : (
          <nav
            aria-label="Primary"
            className="hidden md:flex items-center gap-4 text-[14px] text-[var(--muted)] lg:gap-7"
          >
            <a
              href="#how-it-works"
              className="whitespace-nowrap shrink-0 transition-colors duration-150 hover:text-[var(--ink)] hover:underline underline-offset-4"
            >
              How it works
            </a>
            <a
              href="#formats"
              className="whitespace-nowrap shrink-0 transition-colors duration-150 hover:text-[var(--ink)] hover:underline underline-offset-4"
            >
              Templates
            </a>
            <a
              href="#feedback"
              className="whitespace-nowrap shrink-0 transition-colors duration-150 hover:text-[var(--ink)] hover:underline underline-offset-4"
            >
              Reviews
            </a>
            <a
              href="#faq"
              className="hidden whitespace-nowrap shrink-0 transition-colors duration-150 hover:text-[var(--ink)] hover:underline underline-offset-4 lg:inline"
            >
              FAQ
            </a>
            <button
              type="button"
              onClick={onOpenTemplates}
              className={
                isAdmin
                  ? 'inline-flex h-9 cursor-pointer items-center gap-1.5 whitespace-nowrap shrink-0 rounded-full border border-[var(--ink)]/30 bg-[var(--surface)] px-3.5 text-[13px] font-medium text-[var(--ink)] shadow-[0_1px_2px_rgba(17,17,16,0.04)] transition-colors duration-150 hover:border-[var(--ink)] hover:bg-[var(--ink)] hover:text-white active:scale-[0.98]'
                  : 'inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap shrink-0 text-[13px] text-[var(--muted)] transition-colors duration-150 hover:text-[var(--ink)] hover:underline underline-offset-4'
              }
            >
              {isAdmin ? (
                <>
                  <Upload className="h-3.5 w-3.5" strokeWidth={1.9} />
                  <span>Upload template</span>
                </>
              ) : (
                <>
                  <Lock className="h-3.5 w-3.5" strokeWidth={1.75} />
                  <span>{isSignedIn ? (adminChecking ? 'Checking…' : 'Account') : 'Sign in'}</span>
                </>
              )}
            </button>
            {isSignedIn && onSignOut && (
              <button
                type="button"
                onClick={onSignOut}
                title={userEmail ? `Signed in as ${userEmail}` : 'Sign out'}
                className="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap shrink-0 text-[13px] text-[var(--muted)] transition-colors duration-150 hover:text-[var(--ink)] hover:underline underline-offset-4"
              >
                <LogOut className="h-3.5 w-3.5" strokeWidth={1.75} />
                <span>Sign out</span>
              </button>
            )}
          </nav>
        )}

        {/* Zone 3: Single primary action */}
        <div className="shrink-0">
          {isInSolo ? (
            <button
              type="button"
              onClick={onGoHome}
              className="inline-flex h-9 cursor-pointer items-center whitespace-nowrap shrink-0 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 text-[13px] font-medium text-[var(--ink)] transition-colors duration-150 hover:border-[var(--ink)] active:scale-[0.98] sm:h-10 sm:px-4"
            >
              Exit solo
            </button>
          ) : isInRoom && partnerConnected ? (
            <button
              type="button"
              onClick={onDisconnectRoom}
              className="inline-flex h-9 cursor-pointer items-center gap-1.5 whitespace-nowrap shrink-0 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 text-[13px] font-medium text-[var(--ink)] transition-colors duration-150 hover:border-[#b42318] hover:bg-[#fef2f2] hover:text-[#b42318] active:scale-[0.98] sm:h-10 sm:px-4"
            >
              <PhoneOff className="h-3.5 w-3.5" strokeWidth={1.85} />
              <span>Disconnect</span>
            </button>
          ) : isInRoom ? (
            <button
              type="button"
              onClick={onCopyLink}
              className="inline-flex h-9 cursor-pointer items-center gap-1.5 whitespace-nowrap shrink-0 rounded-full bg-[var(--ink)] px-3.5 text-[13px] font-medium text-white transition-opacity duration-150 hover:opacity-88 active:scale-[0.98] sm:h-10 sm:gap-2 sm:px-4"
            >
              {copied ? <Check className="h-3.5 w-3.5" strokeWidth={2} /> : <Copy className="h-3.5 w-3.5" strokeWidth={1.75} />}
              <span>{copied ? 'Link copied' : 'Invite partner'}</span>
            </button>
          ) : (
            <div className="flex items-center gap-1.5 sm:gap-2">
              <button
                type="button"
                onClick={onOpenTemplates}
                className={
                  isAdmin
                    ? 'inline-flex h-9 cursor-pointer items-center gap-1 whitespace-nowrap shrink-0 rounded-full border border-[var(--ink)]/30 bg-[var(--surface)] px-3 text-[12px] font-medium text-[var(--ink)] transition-colors duration-150 hover:border-[var(--ink)] hover:bg-[var(--ink)] hover:text-white active:scale-[0.98] sm:h-10 sm:gap-1.5 sm:px-3.5 sm:text-[13px] md:hidden'
                    : 'inline-flex h-9 cursor-pointer items-center gap-1 whitespace-nowrap shrink-0 rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 text-[12px] font-medium text-[var(--muted)] transition-colors duration-150 hover:border-[var(--ink)] hover:text-[var(--ink)] active:scale-[0.98] sm:h-10 sm:gap-1.5 sm:px-3 sm:text-[13px] md:hidden'
                }
              >
                {isAdmin ? (
                  <>
                    <Upload className="h-3.5 w-3.5" strokeWidth={1.9} />
                    <span>Upload</span>
                  </>
                ) : (
                  <>
                    <Lock className="h-3.5 w-3.5" strokeWidth={1.75} />
                    <span>{isSignedIn ? (adminChecking ? 'Checking…' : 'Account') : 'Sign in'}</span>
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={onCreateRoom}
                className="inline-flex h-9 cursor-pointer items-center whitespace-nowrap shrink-0 rounded-full bg-[var(--ink)] px-3.5 text-[12px] font-medium text-white transition-opacity duration-150 hover:opacity-88 active:scale-[0.98] sm:h-10 sm:px-5 sm:text-[13px]"
              >
                Start booth
              </button>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
