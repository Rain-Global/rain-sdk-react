import { RainLogger } from "../core/RainLogger";
import type { Subscribable } from "./SessionState";

/**
 * A current value plus its listeners. Equal values are not re-emitted; a throwing listener is
 * logged and never stops delivery to the others.
 *
 * @internal Adapter API.
 */
export class StateStream<T> implements Subscribable<T> {
  #value: T;
  readonly #listeners = new Set<(value: T) => void>();
  readonly #equals: (a: T, b: T) => boolean;
  readonly #onFirstSubscribe: (() => void) | undefined;

  constructor(initial: T, equals: (a: T, b: T) => boolean = Object.is, onFirstSubscribe?: () => void) {
    this.#value = initial;
    this.#equals = equals;
    this.#onFirstSubscribe = onFirstSubscribe;
  }

  get value(): T {
    return this.#value;
  }

  set(next: T): void {
    if (this.#equals(this.#value, next)) return;
    this.#value = next;
    for (const listener of [...this.#listeners]) deliver(listener, next);
  }

  subscribe(listener: (value: T) => void): () => void {
    this.#listeners.add(listener);
    deliver(listener, this.#value);
    if (this.#listeners.size === 1) this.#onFirstSubscribe?.();
    return () => {
      this.#listeners.delete(listener);
    };
  }
}

function deliver<T>(listener: (value: T) => void, value: T): void {
  try {
    listener(value);
  } catch (error) {
    RainLogger.warn("State listener threw", { error: error instanceof Error ? error.name : typeof error });
  }
}
