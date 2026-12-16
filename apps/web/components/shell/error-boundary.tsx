"use client";

import { Component, type ErrorInfo, type ReactNode } from "react";
import { AlertTriangle, RefreshCw, ShieldCheck } from "lucide-react";

/**
 * React error boundary for the workspace shell.
 *
 * Plate (rich-text editor) and ReactFlow (canvas) are both third-party
 * libraries with their own render paths. An unhandled throw in either
 * one — a bad doc state, an unexpected block shape — would otherwise
 * unmount the whole tree and leave the user with a white screen.
 *
 * This boundary catches the throw, shows a grounded "something broke"
 * surface (never a stack trace in prod), and offers a soft reset.
 *
 * Optional recovery action
 * ------------------------
 * The document editor crash that motivated Pass 9 trapped users in a
 * loop: the bad content was persisted, so "Try again" re-rendered the
 * same crashing input. Post-Pass-9, BCM is normalized at every
 * boundary and Plate crashes should be structurally impossible — but
 * as defense in depth, the boundary accepts an `onResetKnownGood`
 * callback. When present, a third "Reset document" button appears.
 * The caller is expected to:
 *   1. Load the stored content
 *   2. Run it through the BCM normalizer (idempotent + defensive)
 *   3. Re-derive Slate and hand it back to the editor
 *   4. Clear the boundary's error state so children re-mount
 *
 * The button is hidden when no callback is provided so unrelated
 * boundaries (e.g. canvas) don't show an action they can't back.
 */

interface Props {
  /** The inner tree to protect. */
  children: ReactNode;
  /**
   * Short label for the surface being protected. Appears in the
   * fallback copy so the user knows which part of the app crashed.
   */
  scope?: string;
  /**
   * Optional recovery hook. When present, the fallback UI offers a
   * "Reset to known-good" button that invokes this callback. The
   * callback should re-normalize the stored content and either
   * replace the input the children render from, or clear enough state
   * that the next render succeeds.
   */
  onResetKnownGood?: () => void;
  /** Label for the reset button. Defaults to "Reset document". */
  resetKnownGoodLabel?: string;
}

interface State {
  error: Error | null;
  /** Tracks the number of times the boundary has been reset without
   * a successful render in between. If the same error recurs after
   * a reset, we stop offering "Try again" (it won't help) and lean
   * the user toward the recovery button. */
  resetAttempts: number;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, resetAttempts: 0 };

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    // Best-effort client-side logging until Langfuse / error tracker is wired.
    if (typeof window !== "undefined") {
      console.error("[Blitz] boundary caught", this.props.scope, error, info);
    }
  }

  handleReset = () => {
    this.setState((prev) => ({ error: null, resetAttempts: prev.resetAttempts + 1 }));
  };

  handleReload = () => {
    if (typeof window !== "undefined") window.location.reload();
  };

  handleResetKnownGood = () => {
    // Run the caller's recovery before clearing our error so the
    // children re-mount against the sanitized input.
    try {
      this.props.onResetKnownGood?.();
    } catch (err) {
      // If recovery itself throws, leave the boundary in place —
      // no good escape hatch beyond full reload.
      console.error("[Blitz] onResetKnownGood threw", err);
      return;
    }
    this.setState({ error: null, resetAttempts: 0 });
  };

  render() {
    if (!this.state.error) return this.props.children;

    const scope = this.props.scope ?? "this view";
    const hasRecovery = Boolean(this.props.onResetKnownGood);
    const looksStuck = this.state.resetAttempts >= 1;

    return (
      <div className="h-full min-h-0 flex items-center justify-center bg-paper-cream p-8">
        <div className="max-w-md bg-paper-white border border-paper-parchment rounded-md p-6 text-center">
          <div className="w-10 h-10 mx-auto mb-3 rounded-full bg-semantic-error/10 flex items-center justify-center">
            <AlertTriangle size={20} className="text-semantic-error" />
          </div>
          <h2 className="font-display text-lg text-ink-black mb-1">Something broke in {scope}</h2>
          <p className="text-sm text-ink-medium mb-4">
            {looksStuck && hasRecovery
              ? "This keeps breaking. Reset to a known-good version — your work is saved in the background."
              : "Your work is saved. Try again — if it keeps breaking, reset or reload."}
          </p>
          <div className="flex items-center justify-center gap-2 flex-wrap">
            {!looksStuck && (
              <button
                onClick={this.handleReset}
                className="text-sm font-medium text-on-accent bg-accent-amber hover:bg-accent-amber-light transition-colors duration-fast px-3 py-1.5 rounded-md"
              >
                Try again
              </button>
            )}
            {hasRecovery && (
              <button
                onClick={this.handleResetKnownGood}
                className="text-sm font-medium text-on-accent bg-accent-amber hover:bg-accent-amber-light transition-colors duration-fast px-3 py-1.5 rounded-md inline-flex items-center gap-1.5"
                title="Re-normalize the stored content and retry"
              >
                <ShieldCheck size={13} />
                {this.props.resetKnownGoodLabel ?? "Reset document"}
              </button>
            )}
            <button
              onClick={this.handleReload}
              className="text-sm font-medium text-ink-medium border border-paper-parchment hover:bg-paper-sand hover:text-ink-dark transition-colors duration-fast px-3 py-1.5 rounded-md inline-flex items-center gap-1.5"
            >
              <RefreshCw size={13} />
              Reload
            </button>
          </div>
        </div>
      </div>
    );
  }
}
