import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false, message: '' };

  static getDerivedStateFromError(error: Error): State {
    let readable = 'Something went wrong while loading this view.';
    try {
      const parsed = JSON.parse(error.message);
      if (parsed && typeof parsed.error === 'string') {
        readable = parsed.error;
      }
    } catch {
      if (error.message) readable = error.message;
    }
    return { hasError: true, message: readable };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Unhandled UI error:', error, info);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex min-h-screen items-center justify-center bg-[var(--bg)] p-6 text-center text-[var(--ink)]">
          <div className="max-w-[440px] space-y-4 rounded-[16px] border border-[var(--border)] bg-[var(--surface)] p-8">
            <h1 className="font-display text-[22px] font-semibold tracking-[-0.02em]">
              Unable to load Duo Booth
            </h1>
            <p className="text-[14px] leading-relaxed text-[var(--muted)]">{this.state.message}</p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="h-10 cursor-pointer rounded-full bg-[var(--ink)] px-5 text-[13px] font-medium text-white transition-opacity duration-150 hover:opacity-88"
            >
              Reload app
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
