import { Component, lazy, Suspense, type ComponentType, type ReactNode } from "react";

import { LoadingNote } from "./LoadingNote";

/**
 * A screen whose code loads when it is first shown (Phase 4: the entry chunk
 * is near its budget). The worker precaches its chunk, so it opens offline.
 * React.lazy keeps a failed load for good, so `reset` makes a new one, and
 * the next render fetches the code again.
 */
export type LazyScreen<P extends object> = { readonly Component: ComponentType<P>; reset: () => void };

export function lazyScreen<P extends object>(load: () => Promise<{ default: ComponentType<P> }>): LazyScreen<P> {
  let Loaded = lazy(load);
  return {
    get Component() {
      return Loaded;
    },
    reset() {
      Loaded = lazy(load);
    },
  };
}

type ScreenLoaderProps<P extends object> = {
  screen: LazyScreen<P>;
  /** What shows, and is announced, while the code loads. */
  loadingText: string;
  /** Hears a load that failed: report it. */
  onFailed: (error: unknown) => void;
  /** Renders the loaded screen. */
  children: (Screen: ComponentType<P>) => ReactNode;
};

/**
 * Shows `screen` once its code has loaded. A load that fails is reported, and
 * the screen says so with a Try again button. The failed load is dropped at
 * once, so Try again, or coming back to the screen later, fetches it again.
 */
export class ScreenLoader<P extends object> extends Component<ScreenLoaderProps<P>, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    this.props.screen.reset();
    this.props.onFailed(error);
  }

  render() {
    if (this.state.failed) {
      return (
        <div className="empty-note">
          <p>This screen couldn&apos;t load.</p>
          <button type="button" className="ghost-button" onClick={() => this.setState({ failed: false })}>
            Try again
          </button>
        </div>
      );
    }
    // Read here, not by the caller: after a reset this is the new load.
    const { Component: Screen } = this.props.screen;
    return <Suspense fallback={<LoadingNote text={this.props.loadingText} />}>{this.props.children(Screen)}</Suspense>;
  }
}
