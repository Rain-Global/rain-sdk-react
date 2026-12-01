/**
 * Where the SDK's logs go. Silent unless a host supplies one via `RainSdk.builder().logger(sink)`.
 * Logs carry ids, codes and counts — never contacts, login codes, keys, signatures or session tokens.
 */
export interface RainLogSink {
  debug(message: string, context?: Record<string, unknown>): void;
  info(message: string, context?: Record<string, unknown>): void;
  warn(message: string, context?: Record<string, unknown>): void;
  error(message: string, context?: Record<string, unknown>): void;
}

const silent: RainLogSink = {
  debug() {},
  info() {},
  warn() {},
  error() {},
};

let sink: RainLogSink = silent;

/** The process-wide logger every SDK package writes through. */
export const RainLogger = {
  setSink(next: RainLogSink | null | undefined): void {
    sink = next ?? silent;
  },
  debug(message: string, context?: Record<string, unknown>): void {
    sink.debug(message, context);
  },
  info(message: string, context?: Record<string, unknown>): void {
    sink.info(message, context);
  },
  warn(message: string, context?: Record<string, unknown>): void {
    sink.warn(message, context);
  },
  error(message: string, context?: Record<string, unknown>): void {
    sink.error(message, context);
  },
};

/** A sink that forwards to `console`, prefixed `[RainSDK]`. */
export const consoleLogSink: RainLogSink = {
  debug: (m, c) => console.debug(`[RainSDK] ${m}`, c ?? ""),
  info: (m, c) => console.info(`[RainSDK] ${m}`, c ?? ""),
  warn: (m, c) => console.warn(`[RainSDK] ${m}`, c ?? ""),
  error: (m, c) => console.error(`[RainSDK] ${m}`, c ?? ""),
};
