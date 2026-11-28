'use client';

import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  /** shown in the fallback and reported to /api/client-error */
  name: string;
  children: ReactNode;
  className?: string;
}
interface State { error: Error | null }

/**
 * Per-widget error boundary: a crash in one dashboard / chart / drawer shows a small recoverable card instead of taking the whole terminal
 * down (app/error.tsx stays the last resort). Resets on "Retry" or when `resetKey` changes.
 */
export class WidgetBoundary extends Component<Props & { resetKey?: string }, State> {
  state: State = { error: null };
  static getDerivedStateFromError(error: Error): State {
    return { error };
  }
  componentDidCatch(error: Error, info: ErrorInfo) {
    try {
      void fetch('/api/client-error', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ where: this.props.name, message: String(error.message).slice(0, 300), stack: String(info.componentStack ?? '').slice(0, 600) }), keepalive: true }).catch(() => {});
    } catch { /* reporting is best-effort */ }
  }
  componentDidUpdate(prev: Props & { resetKey?: string }) {
    if (this.state.error && prev.resetKey !== this.props.resetKey) this.setState({ error: null });
  }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div role="alert" data-testid="widget-error" data-widget={this.props.name} className={`rounded-lg border border-warn/40 bg-warn/10 p-4 text-[13px] text-ink ${this.props.className ?? ''}`}>
        <p className="font-semibold text-warn">{this.props.name} could not be displayed.</p>
        <p className="mt-1 text-muted">The rest of the terminal is unaffected. Your data was not changed.</p>
        <button type="button" onClick={() => this.setState({ error: null })} data-testid="widget-retry" className="mt-3 rounded border border-line bg-panel px-3 py-1 text-[12px] font-semibold hover:bg-line">Retry</button>
      </div>
    );
  }
}
