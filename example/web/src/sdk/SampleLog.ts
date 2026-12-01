import { useSyncExternalStore } from "react";

export type LogLevel = "debug" | "info" | "warn" | "error";

export interface LogEntry {
  readonly id: number;
  readonly at: Date;
  readonly level: LogLevel;
  readonly tag: string;
  readonly message: string;
}

const MAX_ENTRIES = 200;

let entries: readonly LogEntry[] = [];
let nextId = 1;
const listeners = new Set<() => void>();

function write(level: LogLevel, tag: string, message: string): void {
  entries = [{ id: nextId++, at: new Date(), level, tag, message }, ...entries].slice(0, MAX_ENTRIES);
  console[level === "debug" ? "log" : level](`[${tag}] ${message}`);
  for (const listener of listeners) listener();
}

/** The status log shown on the home screen. Never pass it a secret or an exported key. */
export const SampleLog = {
  d: (tag: string, message: string) => write("debug", tag, message),
  i: (tag: string, message: string) => write("info", tag, message),
  w: (tag: string, message: string) => write("warn", tag, message),
  e: (tag: string, message: string) => write("error", tag, message),
  clear(): void {
    entries = [];
    for (const listener of listeners) listener();
  },
  mask(value: string): string {
    return value.length <= 10 ? "****" : `${value.slice(0, 4)}…${value.slice(-4)}`;
  },
};

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useSampleLog(): readonly LogEntry[] {
  return useSyncExternalStore(
    subscribe,
    () => entries,
    () => entries,
  );
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === "string" && code.startsWith("RAIN_") ? `${code}: ${error.message}` : error.message;
  }
  return String(error);
}
