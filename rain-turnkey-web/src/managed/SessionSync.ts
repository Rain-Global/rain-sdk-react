export type SessionSyncEvent = "signedIn" | "signedOut" | "refreshed";

/** Session coordination across the tabs of one origin. */
export interface SessionSync {
  post(event: SessionSyncEvent): void;
  subscribe(listener: (event: SessionSyncEvent) => void): () => void;
  /** Runs `task` while no other tab runs one under the same name. */
  exclusive<T>(task: () => Promise<T>): Promise<T>;
  close(): void;
}

const EVENTS = new Set<unknown>(["signedIn", "signedOut", "refreshed"]);

/**
 * `BroadcastChannel` for events and the Web Locks API for exclusivity. Outside a browser (SSR,
 * tests) events go nowhere and `exclusive` runs the task directly.
 */
export function browserSessionSync(name: string): SessionSync {
  let channel: BroadcastChannel | undefined;
  const listeners = new Set<(event: SessionSyncEvent) => void>();
  const inBrowser = () => typeof window !== "undefined" && typeof BroadcastChannel === "function";

  const open = (): BroadcastChannel | undefined => {
    if (channel || !inBrowser()) return channel;
    channel = new BroadcastChannel(name);
    channel.onmessage = (message: MessageEvent) => {
      if (!EVENTS.has(message.data)) return;
      for (const listener of [...listeners]) listener(message.data as SessionSyncEvent);
    };
    return channel;
  };

  return {
    post(event) {
      open()?.postMessage(event);
    },
    subscribe(listener) {
      listeners.add(listener);
      open();
      return () => listeners.delete(listener);
    },
    exclusive(task) {
      const locks = typeof navigator !== "undefined" && inBrowser() ? navigator.locks : undefined;
      return locks ? locks.request(`${name}:refresh`, () => task()) : task();
    },
    close() {
      listeners.clear();
      channel?.close();
      channel = undefined;
    },
  };
}
