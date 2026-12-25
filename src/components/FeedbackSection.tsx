import { useCallback, useEffect, useMemo, useState, type CSSProperties, type FormEvent } from 'react';
import { MessageSquarePlus, Star, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { createCloudFeedback, fetchCloudFeedback } from '../lib/templateCloud';
import type { FeedbackEntry, FeedbackMode } from '../types/booth';

const MODE_OPTIONS: { id: FeedbackMode; label: string }[] = [
  { id: 'solo', label: 'Solo booth' },
  { id: 'duo', label: 'Duo room' },
  { id: 'templates', label: 'Templates' },
];

const MODE_LABELS: Record<FeedbackMode, string> = {
  solo: 'Solo booth',
  duo: 'Duo room',
  templates: 'Templates',
};

function formatFeedbackDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

function StarRow({ rating, size = 14 }: { rating: number; size?: number }) {
  const clamped = Math.max(0, Math.min(5, Math.round(rating)));
  return (
    <div className="flex items-center gap-0.5" aria-label={`${clamped} out of 5 stars`}>
      {[1, 2, 3, 4, 5].map((value) => {
        const filled = value <= clamped;
        return (
          <Star
            key={value}
            size={size}
            strokeWidth={1.6}
            className={filled ? 'fill-[#d4961c] text-[#d4961c]' : 'fill-transparent text-[#cfcfc9]'}
            aria-hidden="true"
          />
        );
      })}
    </div>
  );
}

export function FeedbackSection() {
  const { user, authBusy, authError, signInWithGoogle } = useAuth();
  const [entries, setEntries] = useState<FeedbackEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [name, setName] = useState('');
  const [rating, setRating] = useState(5);
  const [hoverRating, setHoverRating] = useState<number | null>(null);
  const [mode, setMode] = useState<FeedbackMode>('solo');
  const [message, setMessage] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [justSubmitted, setJustSubmitted] = useState(false);

  const fetchFeedback = useCallback(async (forceRefresh = false) => {
    try {
      setLoadError(null);
      const list = await fetchCloudFeedback({ forceRefresh });
      setEntries(list);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      setLoadError(
        msg.includes('midnight Pacific')
          ? msg
          : 'Unable to load user feedback right now.'
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchFeedback();
  }, [fetchFeedback]);

  useEffect(() => {
    if (user?.displayName && !name.trim()) {
      setName(user.displayName.split(' ')[0].slice(0, 40));
    }
  }, [user, name]);

  useEffect(() => {
    if (!modalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setModalOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [modalOpen]);

  const averageRating = useMemo(() => {
    if (entries.length === 0) return null;
    const sum = entries.reduce((acc, item) => acc + item.rating, 0);
    return (sum / entries.length).toFixed(1);
  }, [entries]);

  // Repeat cards inside one loop half so even 1-3 real reviews fill the wide desktop track smoothly
  const loopHalf = useMemo(() => {
    if (entries.length === 0) return [] as { entry: FeedbackEntry; copyKey: string }[];
    const minCardsPerHalf = 6;
    const repeatCount = Math.max(1, Math.ceil(minCardsPerHalf / entries.length));
    const list: { entry: FeedbackEntry; copyKey: string }[] = [];
    for (let r = 0; r < repeatCount; r++) {
      for (const entry of entries) {
        list.push({ entry, copyKey: `${entry.id}-${r}` });
      }
    }
    return list;
  }, [entries]);

  const marqueeDuration = useMemo(() => {
    const seconds = Math.max(26, loopHalf.length * 6.5);
    return `${seconds}s`;
  }, [loopHalf.length]);

  const handleOpenModal = () => {
    setSubmitError(null);
    setJustSubmitted(false);
    setModalOpen(true);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSubmitError(null);

    const trimmedName = name.trim();
    const trimmedMessage = message.trim();

    if (trimmedName.length < 2) {
      setSubmitError('Enter your name (at least 2 characters).');
      return;
    }
    if (rating < 1 || rating > 5) {
      setSubmitError('Choose a star rating from 1 to 5.');
      return;
    }
    if (trimmedMessage.length < 4) {
      setSubmitError('Write a short note (at least 4 characters).');
      return;
    }

    setSubmitting(true);
    try {
      const entry = await createCloudFeedback({
        name: trimmedName,
        rating,
        mode,
        message: trimmedMessage,
      });

      setEntries((prev) => [entry, ...prev]);
      setMessage('');
      setRating(5);
      setHoverRating(null);
      setJustSubmitted(true);
      setModalOpen(false);
    } catch (err) {
      let readable = err instanceof Error ? err.message : 'Could not post feedback.';
      try {
        const parsed = JSON.parse(readable);
        if (parsed?.error) readable = parsed.error;
      } catch {
        // Keep plain error message
      }
      setSubmitError(readable);
    } finally {
      setSubmitting(false);
    }
  };

  const displayRating = hoverRating ?? rating;

  const renderCard = (entry: FeedbackEntry, key: string, ariaHidden?: boolean) => (
    <article
      key={key}
      aria-hidden={ariaHidden}
      className="flex h-[204px] w-[min(82vw,320px)] shrink-0 flex-col justify-between rounded-[14px] border border-[var(--border)] bg-[var(--surface)] p-5 text-left transition-colors duration-150 hover:border-[var(--border-strong)] sm:w-[356px]"
    >
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-3">
          <StarRow rating={entry.rating} />
          <span className="font-mono-num text-[12px] text-[var(--muted)]">
            {entry.rating}.0 / 5
          </span>
        </div>
        <p className="line-clamp-4 text-[14px] leading-[1.6] text-[var(--ink)]">
          “{entry.message}”
        </p>
      </div>

      <div className="flex items-baseline justify-between gap-3 border-t border-[var(--border)] pt-3 text-[12px] text-[var(--muted)]">
        <span className="truncate font-medium text-[var(--ink)]">{entry.name}</span>
        <span className="shrink-0 whitespace-nowrap">
          <span>{MODE_LABELS[entry.mode] ?? 'Duo room'}</span>
          {formatFeedbackDate(entry.createdAt) && (
            <>
              <span className="mx-1.5" aria-hidden="true">·</span>
              <span className="font-mono-num">{formatFeedbackDate(entry.createdAt)}</span>
            </>
          )}
        </span>
      </div>
    </article>
  );

  return (
    <section
      id="feedback"
      aria-labelledby="feedback-heading"
      className="border-t border-[var(--border)] py-14 sm:py-16 lg:py-20"
    >
      <div className="mb-8 flex flex-col gap-4 sm:mb-10 md:flex-row md:items-end md:justify-between">
        <div>
          <h2
            id="feedback-heading"
            className="font-display text-[26px] font-semibold tracking-[-0.025em] text-[var(--ink)] sm:text-[28px]"
          >
            User feedback
          </h2>
          <p className="mt-2 text-[15px] text-[var(--muted)]">
            {entries.length > 0 && averageRating
              ? 'Notes from people shooting solo strips, duo rooms, and custom frames.'
              : 'Tried Duo Booth? Share a quick star rating and note for other visitors.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-4 text-[13px] text-[var(--muted)]">
          {averageRating && (
            <div className="flex items-center gap-2">
              <StarRow rating={Math.round(Number(averageRating))} size={13} />
              <span className="font-mono-num font-medium text-[var(--ink)]">{averageRating}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono-num">
                {entries.length} {entries.length === 1 ? 'review' : 'reviews'}
              </span>
            </div>
          )}

          <button
            type="button"
            onClick={handleOpenModal}
            className="inline-flex h-10 cursor-pointer items-center gap-2 whitespace-nowrap shrink-0 rounded-full border border-[var(--ink)] bg-[var(--surface)] px-5 text-[13px] font-medium text-[var(--ink)] shadow-[0_1px_2px_rgba(17,17,16,0.05)] transition-colors duration-150 hover:bg-[var(--ink)] hover:text-white active:scale-[0.98]"
          >
            <MessageSquarePlus className="h-3.5 w-3.5" strokeWidth={1.9} />
            <span>Write feedback</span>
          </button>
        </div>
      </div>

      {justSubmitted && (
        <p
          role="status"
          className="mb-6 text-[13px] font-medium text-[var(--accent-live)]"
        >
          Thanks for sharing — your feedback is now live in the scrolling wall below.
        </p>
      )}

      {loading ? (
        <div className="flex gap-4 overflow-hidden">
          {[0, 1, 2].map((i) => (
            <div
              key={i}
              className="h-[204px] w-[min(82vw,320px)] shrink-0 animate-pulse rounded-[14px] border border-[var(--border)] bg-[var(--surface-muted)] sm:w-[356px]"
            />
          ))}
        </div>
      ) : loadError ? (
        <div className="flex flex-col items-center justify-center gap-3 rounded-[14px] border border-[var(--border)] bg-[var(--surface)] px-6 py-12 text-center">
          <p className="text-[14px] text-[var(--muted)]">{loadError}</p>
          <button
            type="button"
            onClick={() => {
              void fetchFeedback(true);
            }}
            className="h-10 cursor-pointer rounded-full border border-[var(--border-strong)] bg-[var(--bg)] px-5 text-[13px] font-medium text-[var(--ink)] transition-colors duration-150 hover:border-[var(--ink)]"
          >
            Try again
          </button>
        </div>
      ) : entries.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-[16px] border border-dashed border-[var(--border-strong)] bg-[var(--surface)] px-6 py-14 text-center">
          <div className="mb-4">
            <StarRow rating={5} size={18} />
          </div>
          <h3 className="font-display text-[20px] font-semibold tracking-[-0.02em] text-[var(--ink)]">
            Be the first to leave feedback
          </h3>
          <p className="mt-2 max-w-[44ch] text-[14px] leading-relaxed text-[var(--muted)]">
            Once visitors post a rating and note, their cards glide continuously across this row.
          </p>
          <button
            type="button"
            onClick={handleOpenModal}
            className="mt-6 inline-flex h-11 cursor-pointer items-center gap-2 whitespace-nowrap rounded-full bg-[var(--ink)] px-6 text-[14px] font-medium text-white transition-opacity duration-150 hover:opacity-88 active:scale-[0.98]"
          >
            <MessageSquarePlus className="h-4 w-4" strokeWidth={2} />
            <span>Write first review</span>
          </button>
        </div>
      ) : (
        <div
          className="feedback-marquee-viewport feedback-marquee-mask -mx-4 overflow-hidden px-4 py-1 sm:-mx-6 sm:px-6"
          aria-label="Scrolling user feedback"
        >
          <div
            className="feedback-marquee-track gap-4 pr-4"
            style={{ '--marquee-duration': marqueeDuration } as CSSProperties}
          >
            {loopHalf.map(({ entry, copyKey }) => renderCard(entry, `a-${copyKey}`))}
            {loopHalf.map(({ entry, copyKey }) => renderCard(entry, `b-${copyKey}`, true))}
          </div>
        </div>
      )}

      {/* Feedback Composer Modal */}
      {modalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="feedback-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-black/45 p-4 backdrop-blur-[2px]"
          onClick={(e) => {
            if (e.target === e.currentTarget && !submitting) setModalOpen(false);
          }}
        >
          <div className="my-auto w-full max-w-[460px] rounded-[16px] border border-[var(--border)] bg-[var(--surface)] p-5 shadow-[0_24px_64px_rgba(17,17,16,0.18)] sm:p-6">
            <div className="mb-5 flex items-start justify-between gap-4">
              <div>
                <h3
                  id="feedback-modal-title"
                  className="font-display text-[20px] font-semibold tracking-[-0.02em] text-[var(--ink)]"
                >
                  Share your feedback
                </h3>
                <p className="mt-1 text-[13px] text-[var(--muted)]">
                  Your note and star rating will appear in the scrolling feedback row.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                disabled={submitting}
                aria-label="Close feedback form"
                className="inline-flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-full border border-[var(--border)] text-[var(--muted)] transition-colors duration-150 hover:border-[var(--ink)] hover:text-[var(--ink)] disabled:opacity-45"
              >
                <X className="h-4 w-4" strokeWidth={1.85} />
              </button>
            </div>

            <form onSubmit={handleSubmit} className="space-y-4">
              {/* Interactive Star Rating */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label className="text-[13px] font-medium text-[var(--ink)]">Rating</label>
                  <span className="font-mono-num text-[12px] text-[var(--muted)]">
                    {displayRating} of 5 stars
                  </span>
                </div>
                <div
                  className="flex items-center gap-1.5"
                  onMouseLeave={() => setHoverRating(null)}
                >
                  {[1, 2, 3, 4, 5].map((value) => {
                    const active = value <= displayRating;
                    return (
                      <button
                        key={value}
                        type="button"
                        onClick={() => setRating(value)}
                        onMouseEnter={() => setHoverRating(value)}
                        aria-label={`Rate ${value} ${value === 1 ? 'star' : 'stars'}`}
                        aria-pressed={rating === value}
                        className="inline-flex h-10 w-10 cursor-pointer items-center justify-center rounded-[10px] border border-[var(--border)] bg-[var(--bg)] transition-colors duration-150 hover:border-[var(--ink)]"
                      >
                        <Star
                          size={20}
                          strokeWidth={1.65}
                          className={
                            active
                              ? 'fill-[#d4961c] text-[#d4961c]'
                              : 'fill-transparent text-[#b8b8b2]'
                          }
                        />
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Name */}
              <div className="space-y-1.5">
                <label htmlFor="feedback-name" className="text-[13px] font-medium text-[var(--ink)]">
                  Your name
                </label>
                <input
                  id="feedback-name"
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  maxLength={40}
                  placeholder="Alex"
                  required
                  className="h-11 w-full rounded-[10px] border border-[var(--border)] bg-[var(--bg)] px-3.5 text-[14px] text-[var(--ink)] placeholder:text-[var(--muted)] transition-colors duration-150 focus:border-[var(--ink)] focus:outline-none"
                />
              </div>

              {/* What they tried (interactive segmented control) */}
              <div className="space-y-1.5">
                <span className="block text-[13px] font-medium text-[var(--ink)]">
                  What did you use?
                </span>
                <div className="grid grid-cols-3 gap-1 rounded-[10px] bg-[var(--surface-muted)] p-1">
                  {MODE_OPTIONS.map((opt) => {
                    const active = mode === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setMode(opt.id)}
                        className={`h-9 cursor-pointer whitespace-nowrap rounded-[7px] px-2 text-[12px] font-medium transition-colors duration-150 ${
                          active
                            ? 'bg-[var(--surface)] text-[var(--ink)] shadow-[0_1px_2px_rgba(17,17,16,0.08)]'
                            : 'text-[var(--muted)] hover:text-[var(--ink)]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Message */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label
                    htmlFor="feedback-message"
                    className="text-[13px] font-medium text-[var(--ink)]"
                  >
                    Feedback
                  </label>
                  <span className="font-mono-num text-[11px] text-[var(--muted)]">
                    {message.length}/280
                  </span>
                </div>
                <textarea
                  id="feedback-message"
                  rows={3}
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  maxLength={280}
                  placeholder="Tell others how the booth or templates worked for you…"
                  required
                  className="w-full resize-none rounded-[10px] border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2.5 text-[14px] leading-relaxed text-[var(--ink)] placeholder:text-[var(--muted)] transition-colors duration-150 focus:border-[var(--ink)] focus:outline-none"
                />
              </div>

              {submitError && (
                <p role="alert" className="text-[13px] font-medium text-[#a3261a]">
                  {submitError}
                </p>
              )}

              {!user ? (
                <div className="space-y-3 rounded-[12px] border border-[var(--border)] bg-[var(--bg)] p-4 text-center">
                  <p className="text-[13px] leading-relaxed text-[var(--muted)]">
                    Sign in with Google to verify your review before posting it to the scrolling wall.
                  </p>
                  {authError && (
                    <p role="alert" className="text-[12px] font-medium text-[#a3261a]">
                      {authError}
                    </p>
                  )}
                  <button
                    type="button"
                    disabled={authBusy}
                    onClick={signInWithGoogle}
                    className="h-10 cursor-pointer rounded-full bg-[var(--ink)] px-5 text-[13px] font-medium text-white transition-opacity duration-150 hover:opacity-88 disabled:opacity-50"
                  >
                    {authBusy ? 'Signing in…' : 'Sign in with Google'}
                  </button>
                </div>
              ) : null}

              <div className="flex items-center justify-end gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  disabled={submitting}
                  className="h-10 cursor-pointer whitespace-nowrap rounded-full border border-[var(--border)] bg-[var(--surface)] px-5 text-[13px] font-medium text-[var(--ink)] transition-colors duration-150 hover:border-[var(--ink)] disabled:opacity-45"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting || !user}
                  className="h-10 cursor-pointer whitespace-nowrap rounded-full bg-[var(--ink)] px-5 text-[13px] font-medium text-white transition-opacity duration-150 hover:opacity-88 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {submitting ? 'Posting…' : 'Post feedback'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </section>
  );
}
