export interface MinimalAbortSignal {
  readonly aborted: boolean;
  addEventListener(type: "abort", listener: () => void, options?: { once?: boolean }): void;
  removeEventListener(type: "abort", listener: () => void): void;
}

export interface MinimalAbortController {
  readonly signal: MinimalAbortSignal;
  abort(): void;
}

/**
 * Creates a standard AbortController when available (global or Zotero main window),
 * falling back to a tiny pure-JS implementation so plugin sandboxes lacking
 * AbortController never throw ReferenceError.
 */
export function createAbortController(): AbortController {
  if (typeof AbortController === "function") {
    return new AbortController();
  }
  try {
    const win =
      typeof Zotero !== "undefined" && typeof Zotero.getMainWindow === "function"
        ? (Zotero.getMainWindow() as any)
        : null;
    if (win && typeof win.AbortController === "function") {
      return new win.AbortController() as AbortController;
    }
  } catch {
    // Fall through to pure-JS implementation
  }

  let aborted = false;
  const listeners = new Set<() => void>();
  const onceListeners = new Set<() => void>();

  const signal: MinimalAbortSignal = {
    get aborted() {
      return aborted;
    },
    addEventListener(type, listener, options) {
      if (type !== "abort" || typeof listener !== "function") return;
      if (aborted) {
        listener();
        return;
      }
      listeners.add(listener);
      if (options?.once) onceListeners.add(listener);
    },
    removeEventListener(type, listener) {
      if (type !== "abort") return;
      listeners.delete(listener);
      onceListeners.delete(listener);
    },
  };

  return {
    signal,
    abort() {
      if (aborted) return;
      aborted = true;
      for (const fn of Array.from(listeners)) {
        if (onceListeners.has(fn)) {
          listeners.delete(fn);
          onceListeners.delete(fn);
        }
        fn();
      }
    },
  } as unknown as AbortController;
}
