import { afterEach, describe, expect, it, vi } from "vitest";
import { isRainError, RainError } from "../src/core/RainError";
import { type SessionBackend, SessionCoordinator } from "../src/session/SessionCoordinator";
import { SessionPolicy } from "../src/session/SessionPolicy";
import { ProviderSessionState } from "../src/session/SessionState";

interface FakeSession {
  expiresAtEpochSeconds: number;
}

class FakeBackend implements SessionBackend<FakeSession> {
  session: FakeSession | undefined;
  refreshes = 0;
  refreshError: unknown;
  refreshTtl: number | null | undefined;
  constructor(
    private readonly now: () => number,
    expiresIn: number | undefined,
  ) {
    this.session = expiresIn === undefined ? undefined : { expiresAtEpochSeconds: now() + expiresIn };
  }
  async readSession() {
    return this.session;
  }
  async refresh(expirationSeconds: number | null) {
    this.refreshes += 1;
    this.refreshTtl = expirationSeconds;
    if (this.refreshError) throw this.refreshError;
    this.session = { expiresAtEpochSeconds: this.now() + 900 };
  }
  isAuthFailure(error: unknown) {
    return (error as { status?: number })?.status === 401;
  }
  isTransient(error: unknown) {
    return (error as { status?: number })?.status === 503;
  }
}

const status = (code: number) => Object.assign(new Error(`HTTP ${code}`), { status: code });
const T0 = 1_800_000_000;

function setup(expiresIn: number | undefined, policy = SessionPolicy.defaults) {
  const clock = { now: T0 };
  const backend = new FakeBackend(() => clock.now, expiresIn);
  const onSessionExpired = vi.fn();
  const sleep = vi.fn(async () => {});
  const coordinator = new SessionCoordinator(backend, policy, {
    onSessionExpired,
    nowSeconds: () => clock.now,
    sleep,
  });
  return { clock, backend, onSessionExpired, sleep, coordinator };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => {
  vi.useRealTimers();
});

describe("SessionPolicy", () => {
  it("defaults match native", () => {
    expect(SessionPolicy.create()).toEqual({
      refreshBufferSeconds: 60,
      autoRefresh: true,
      refreshExpirationSeconds: null,
      maxTransientRetries: 2,
      initialRetryDelayMs: 500,
      maxRetryDelayMs: 4000,
    });
  });

  it.each([
    { refreshBufferSeconds: -1 },
    { maxTransientRetries: 1.5 },
    { refreshExpirationSeconds: 0 },
    { initialRetryDelayMs: 1000, maxRetryDelayMs: 500 },
    { maxRetryDelayMs: Number.NaN },
  ])("rejects %o at construction", (options) => {
    expect(() => SessionPolicy.create(options)).toThrow(RainError.InvalidConfig);
  });
});

describe("SessionCoordinator", () => {
  it("runs a call on a live session without refreshing", async () => {
    const { backend, coordinator } = setup(600);
    await expect(coordinator.executeRead(async () => "ok")).resolves.toBe("ok");
    expect(backend.refreshes).toBe(0);
    expect(coordinator.currentState()).toEqual(ProviderSessionState.active(T0 + 600));
  });

  it("refreshes proactively inside the buffer, once for concurrent callers", async () => {
    const { backend, coordinator } = setup(30, SessionPolicy.create({ refreshExpirationSeconds: 1200 }));
    await Promise.all([coordinator.executeRead(async () => 1), coordinator.executeWrite(async () => 2)]);
    expect(backend.refreshes).toBe(1);
    expect(backend.refreshTtl).toBe(1200);
  });

  it("proceeds on the current session when a proactive refresh fails transiently", async () => {
    const { backend, coordinator, onSessionExpired } = setup(30);
    backend.refreshError = status(503);
    await expect(coordinator.executeRead(async () => "ok")).resolves.toBe("ok");
    expect(onSessionExpired).not.toHaveBeenCalled();
  });

  it("refreshes and retries once after a rejected session, then gives up with TokenExpired", async () => {
    const { backend, coordinator, onSessionExpired } = setup(600);
    const block = vi.fn().mockRejectedValueOnce(status(401)).mockResolvedValueOnce("sent");
    await expect(coordinator.executeWrite(block)).resolves.toBe("sent");
    expect(backend.refreshes).toBe(1);

    const rejected = vi.fn().mockRejectedValue(status(401));
    const error = await coordinator.executeWrite(rejected).catch((e: unknown) => e);
    expect(isRainError(error) && error.kind).toBe("tokenExpired");
    await flush();
    expect(onSessionExpired).toHaveBeenCalledTimes(1);
  });

  it("retries transient failures for reads only", async () => {
    const { coordinator, sleep } = setup(600);
    const read = vi
      .fn()
      .mockRejectedValueOnce(status(503))
      .mockRejectedValueOnce(status(503))
      .mockResolvedValue(7);
    await expect(coordinator.executeRead(read)).resolves.toBe(7);
    expect(sleep.mock.calls.map((c) => (c as unknown[])[0])).toEqual([500, 1000]);

    const write = vi.fn().mockRejectedValue(status(503));
    await expect(coordinator.executeWrite(write)).rejects.toMatchObject({ status: 503 });
    expect(write).toHaveBeenCalledTimes(1);
  });

  it("fires onSessionExpired once per death, never before a session was seen", async () => {
    const none = setup(undefined);
    await expect(none.coordinator.executeRead(async () => 1)).rejects.toBeInstanceOf(RainError.TokenExpired);
    await flush();
    expect(none.onSessionExpired).not.toHaveBeenCalled();

    const { clock, backend, coordinator, onSessionExpired } = setup(
      600,
      SessionPolicy.create({ autoRefresh: false }),
    );
    await coordinator.executeRead(async () => 1);
    clock.now += 601;
    await expect(coordinator.executeRead(async () => 1)).rejects.toBeInstanceOf(RainError.TokenExpired);
    await expect(coordinator.executeRead(async () => 1)).rejects.toBeInstanceOf(RainError.TokenExpired);
    await flush();
    expect(onSessionExpired).toHaveBeenCalledTimes(1);

    backend.session = { expiresAtEpochSeconds: clock.now + 600 };
    await coordinator.executeRead(async () => 1);
    clock.now += 601;
    await coordinator.executeRead(async () => 1).catch(() => {});
    await flush();
    expect(onSessionExpired).toHaveBeenCalledTimes(2);
  });

  it("publishes state changes and reports a silent expiry while monitored", async () => {
    vi.useFakeTimers();
    const { clock, coordinator, onSessionExpired } = setup(120);
    const states: string[] = [];
    const unsubscribe = coordinator.sessionState.subscribe((s) => states.push(s.status));
    await vi.advanceTimersByTimeAsync(0);
    expect(states).toEqual(["loading", "active"]);
    clock.now += 121;
    await vi.advanceTimersByTimeAsync(121_000);
    expect(states).toEqual(["loading", "active", "expired"]);
    expect(onSessionExpired).toHaveBeenCalledTimes(1);
    unsubscribe();
    coordinator.stopMonitoring();
  });

  it("a deliberate sign-out and a stopped coordinator never fire the hook", async () => {
    const { backend, coordinator, onSessionExpired } = setup(600);
    await coordinator.sync();
    backend.session = undefined;
    coordinator.noteSignedOut();
    expect(coordinator.currentState()).toEqual(ProviderSessionState.unauthenticated);

    backend.session = { expiresAtEpochSeconds: T0 + 600 };
    await coordinator.sync();
    coordinator.stopMonitoring();
    backend.session = undefined;
    await coordinator.sync();
    await flush();
    expect(onSessionExpired).not.toHaveBeenCalled();
  });

  it("refreshNow forces a refresh and surfaces TokenExpired when it fails", async () => {
    const { backend, coordinator } = setup(600);
    await coordinator.refreshNow();
    expect(backend.refreshes).toBe(1);
    backend.refreshError = status(401);
    await expect(coordinator.refreshNow()).rejects.toBeInstanceOf(RainError.TokenExpired);
  });

  it("recoverRejectedSession publishes the refreshed session", async () => {
    const { backend, coordinator } = setup(600);
    await coordinator.sync();
    await coordinator.recoverRejectedSession(status(401));
    expect(backend.refreshes).toBe(1);
    expect(coordinator.currentState()).toEqual(ProviderSessionState.active(T0 + 900));
  });

  it("runs refreshes through the backend's exclusive section and skips one another tab already did", async () => {
    const clock = { now: T0 };
    const backend = new FakeBackend(() => clock.now, 30);
    const exclusive = vi.fn(async (task: () => Promise<unknown>) => {
      backend.session = { expiresAtEpochSeconds: clock.now + 900 };
      return task();
    });
    const exclusiveSection = exclusive as unknown as <T>(task: () => Promise<T>) => Promise<T>;
    const coordinator = new SessionCoordinator(
      { ...bind(backend), exclusive: exclusiveSection },
      SessionPolicy.defaults,
      {
        nowSeconds: () => clock.now,
      },
    );
    await coordinator.executeRead(async () => 1);
    expect(exclusive).toHaveBeenCalledTimes(1);
    expect(backend.refreshes).toBe(0);
  });
});

function bind(backend: FakeBackend): SessionBackend<FakeSession> {
  return {
    readSession: () => backend.readSession(),
    refresh: (ttl) => backend.refresh(ttl),
    isAuthFailure: (e) => backend.isAuthFailure(e),
    isTransient: (e) => backend.isTransient(e),
  };
}
