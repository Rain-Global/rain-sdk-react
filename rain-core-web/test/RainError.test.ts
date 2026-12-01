import { describe, expect, it } from "vitest";
import { isRainError, RainError, RainErrorCode } from "../src/core/RainError";

describe("RainErrorCode", () => {
  it("pins the cross-platform code table (RainErrorCodeParityTest / ErrorMappingTests)", () => {
    expect(RainErrorCode).toEqual({
      sdkNotInitialized: "RAIN_101",
      invalidConfig: "RAIN_102",
      invalidRpcUrl: "RAIN_103",
      chainNotSupported: "RAIN_104",
      tokenExpired: "RAIN_201",
      unauthorized: "RAIN_202",
      invalidLoginCode: "RAIN_203",
      networkError: "RAIN_301",
      transactionPending: "RAIN_302",
      transactionOutcomeUnknown: "RAIN_305",
      userRejected: "RAIN_401",
      insufficientFunds: "RAIN_402",
      transactionSimulationFailed: "RAIN_403",
      walletUnavailable: "RAIN_404",
      withdrawalRevertedByNetwork: "RAIN_405",
      invalidAmount: "RAIN_406",
      walletNotAuthorized: "RAIN_407",
      providerError: "RAIN_501",
      internalError: "RAIN_502",
    });
  });

  it("maps every case to its code", () => {
    const cause = new Error("boom");
    const cases: [RainError, string][] = [
      [new RainError.SdkNotInitialized(), "RAIN_101"],
      [new RainError.InvalidConfig("x"), "RAIN_102"],
      [new RainError.ProviderNotRegistered("x"), "RAIN_102"],
      [new RainError.InvalidRpcUrl("x"), "RAIN_103"],
      [new RainError.ChainNotSupported(43114, "x"), "RAIN_104"],
      [new RainError.TokenExpired(), "RAIN_201"],
      [new RainError.Unauthorized("x"), "RAIN_202"],
      [new RainError.InvalidLoginCode(), "RAIN_203"],
      [new RainError.NetworkError(undefined, cause), "RAIN_301"],
      [new RainError.TransactionPending("status-id"), "RAIN_302"],
      [new RainError.UserRejected(), "RAIN_401"],
      [new RainError.InsufficientFunds(), "RAIN_402"],
      [new RainError.TransactionSimulationFailed(cause), "RAIN_403"],
      [new RainError.WalletUnavailable(), "RAIN_404"],
      [new RainError.WithdrawalRevertedByNetwork(), "RAIN_405"],
      [new RainError.InvalidAmount("1.005", "too many decimals"), "RAIN_406"],
      [new RainError.WalletNotAuthorized("0x1", "0x2"), "RAIN_407"],
      [new RainError.InsufficientTokenBalance("2", "1", "mint"), "RAIN_402"],
      [new RainError.TokenAccountNotFound("wallet", "mint"), "RAIN_402"],
      [new RainError.TokenNotFound("mint", 901), "RAIN_102"],
      [new RainError.InvalidRecipient("addr", "why"), "RAIN_102"],
      [new RainError.ProviderError(cause), "RAIN_501"],
      [new RainError.InternalError("x"), "RAIN_502"],
    ];
    for (const [error, code] of cases) {
      expect(error.code).toBe(code);
      expect(error).toBeInstanceOf(RainError);
      expect(error).toBeInstanceOf(Error);
      expect(error.message.startsWith(`RainSDK Error [${code}]: `)).toBe(true);
    }
  });

  it("supports instanceof per case and payload-insensitive matching", () => {
    const a = new RainError.InsufficientFunds("1", "0", "SOL");
    expect(a).toBeInstanceOf(RainError.InsufficientFunds);
    expect(a).not.toBeInstanceOf(RainError.TokenAccountNotFound);
    expect(a.matches(new RainError.InsufficientFunds())).toBe(true);
    expect(a.matches(new RainError.TokenAccountNotFound("w", "t"))).toBe(false);
    expect(a.message).toContain("required 1 SOL, available 0 SOL");
  });
});

describe("isRainError", () => {
  it("recognizes the brand even across copies of the package", () => {
    expect(isRainError(new RainError.TokenExpired())).toBe(true);
    const foreign = { [Symbol.for("xyz.rain.RainError")]: true, code: "RAIN_201" };
    expect(isRainError(foreign)).toBe(true);
    expect(isRainError(new Error("x"))).toBe(false);
    expect(isRainError(null)).toBe(false);
  });
});

describe("RainError.from", () => {
  it("passes a RainError through", () => {
    const e = new RainError.TokenExpired();
    expect(RainError.from(e)).toBe(e);
  });

  it("maps WebAuthn cancellation to userRejected", () => {
    const e = Object.assign(new Error("The operation either timed out or was not allowed."), {
      name: "NotAllowedError",
    });
    expect(RainError.from(e)).toBeInstanceOf(RainError.UserRejected);
  });

  it("maps fetch failures to networkError", () => {
    expect(RainError.from(new TypeError("Failed to fetch"))).toBeInstanceOf(RainError.NetworkError);
  });

  it("classifies vendor prose and EIP-1193 4001", () => {
    expect(RainError.from(new Error("User rejected the request"))).toBeInstanceOf(RainError.UserRejected);
    expect(RainError.from({ code: 4001, message: "nope" })).toBeInstanceOf(RainError.UserRejected);
    expect(RainError.from(new Error("insufficient funds for gas"))).toBeInstanceOf(
      RainError.InsufficientFunds,
    );
    class UserRejectedRequestError extends Error {}
    expect(RainError.from(new UserRejectedRequestError("x"))).toBeInstanceOf(RainError.UserRejected);
  });

  it("does not classify single words", () => {
    expect(RainError.fromVendorMessage("Transaction cancelled")).toBeUndefined();
    expect(RainError.fromVendorMessage("User doesn't have an embedded wallet")).toBeUndefined();
    expect(RainError.from(new Error("rejected"))).toBeInstanceOf(RainError.ProviderError);
  });

  it("consults registered mappers first", () => {
    class VendorExpired extends Error {}
    RainError.registerErrorMapper((e) =>
      e instanceof VendorExpired ? new RainError.TokenExpired() : undefined,
    );
    expect(RainError.from(new VendorExpired("user rejected"))).toBeInstanceOf(RainError.TokenExpired);
  });
});
