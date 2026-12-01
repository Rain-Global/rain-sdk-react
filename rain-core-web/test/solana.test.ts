import { describe, expect, it, vi } from "vitest";
import { isRainError } from "../src/core/RainError";
import { RainSdk } from "../src/core/RainSdk";
import type { UnsignedSolanaTransfer } from "../src/models/UnsignedSolanaTransfer";
import { JsonRpcClient } from "../src/services/chain-reader/JsonRpcClient";
import { RainSolanaSupport } from "../src/services/solana/RainSolanaSupport";
import {
  SolanaCollateralAccounts,
  SolanaWithdrawMessages,
} from "../src/services/solana/SolanaCollateralWithdraw";
import { SolanaInstructions } from "../src/services/solana/SolanaInstructions";
import { SolanaProgramAddress } from "../src/services/solana/SolanaProgramAddress";
import {
  AccountMeta,
  compactU16,
  SolanaPrograms,
  SolanaTransactionBuilder,
} from "../src/services/solana/SolanaTransactionBuilder";
import { SolanaTransactionDecoder } from "../src/services/solana/SolanaTransactionDecoder";
import { decodeBase58, encodeBase58 } from "../src/utils/base58";
import { decodeBase64Strict } from "../src/utils/base64";
import { bytesToHex } from "../src/utils/hex";
import { mockWallet, rpcFetch } from "./helpers";

const hex = (bytes: Uint8Array) => bytesToHex(bytes, false);
const seq = (start: number) => Uint8Array.from({ length: 32 }, (_, i) => i + start);
const filled = (value: number, length = 32) => new Uint8Array(length).fill(value);
const b64 = (value: string) => decodeBase64Strict(value) as Uint8Array;

describe("SolanaTransactionBuilder", () => {
  const from = encodeBase58(seq(1));
  const to = encodeBase58(seq(33));
  const blockhash = encodeBase58(seq(65));

  it("encodes compact-u16 lengths", () => {
    expect([...compactU16(0)]).toEqual([0]);
    expect([...compactU16(127)]).toEqual([127]);
    expect([...compactU16(128)]).toEqual([0x80, 0x01]);
  });

  it("lays out a native transfer exactly", () => {
    const tx = SolanaTransactionBuilder.buildTransferBytes(from, to, 1_000_000_000n, blockhash);
    expect(tx.length).toBe(215);
    expect([...tx.subarray(0, 1)]).toEqual([1]);
    expect(tx.subarray(1, 65).every((b) => b === 0)).toBe(true);
    expect([...tx.subarray(65, 69)]).toEqual([1, 0, 1, 3]);
    expect([...tx.subarray(69, 101)]).toEqual([...seq(1)]);
    expect([...tx.subarray(101, 133)]).toEqual([...seq(33)]);
    expect(tx.subarray(133, 165).every((b) => b === 0)).toBe(true);
    expect([...tx.subarray(165, 197)]).toEqual([...seq(65)]);
    expect([...tx.subarray(197)]).toEqual([
      1, 2, 2, 0, 1, 12, 2, 0, 0, 0, 0x00, 0xca, 0x9a, 0x3b, 0, 0, 0, 0,
    ]);
  });

  it("rejects a signer besides the fee payer", () => {
    const extra = encodeBase58(seq(97));
    expect(() =>
      SolanaTransactionBuilder.buildTransactionBytes({
        feePayer: from,
        recentBlockhash: blockhash,
        instructions: [
          {
            programId: SolanaPrograms.system,
            accounts: [
              AccountMeta.writable(from, true),
              AccountMeta.writable(extra, true),
              AccountMeta.writable(to),
            ],
            data: new Uint8Array(),
          },
        ],
      }),
    ).toThrow("Transaction requires 1 signer(s) besides the fee payer");
  });

  it("rejects a non-32-byte address", () => {
    expect(() =>
      SolanaTransactionBuilder.buildTransferBytes(encodeBase58(new Uint8Array(31)), to, 1n, blockhash),
    ).toThrow();
  });
});

describe("SolanaTransactionBuilder SPL (solders parity)", () => {
  const spl = {
    owner: "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM",
    source: "FGETo8T8wMcN2wCjav8VK6eh3dLk63evNDPxzLSJra8B",
    destination: "DJcjpsHnWXSucjUpourygEN3mkcQwSHG6d5b2AzLSfSn",
    destinationOwner: "4zvwRjXUKGfvwnParsHAS3HuSVzV5cA4McphgmoCtajS",
    mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    tokenProgramId: SolanaPrograms.splToken,
    amount: 1_500_000n,
    decimals: 6,
    recentBlockhash: "5Pk716N113awdSaUDZEPZVi9Zs6hJmG5KCJtp5qQK3LB",
  };

  it("matches the transfer-only golden", () => {
    const tx = SolanaTransactionBuilder.buildSplTransferBytes({ ...spl, createDestinationAccount: false });
    expect(hex(tx)).toBe(
      "0100000000000000000000000000000000000000000000000000000000000000000000000000000000000000" +
        "000000000000000000000000000000000000000000010002057e8c088760bfde1dddcf32c17f209b8242ee52" +
        "aaf131facd88d0ea2c6d0b06f2d3ea8cf5acaca8cd05207512175c43cef54a5dd99ede20a16b55253738f397" +
        "dcb6cf86c040eaa718bcca6c81c5e6de2d9268577c8dd1bf41607975c62e9684a7c6fa7af3bedbad3a3d65f3" +
        "6aabc97431b1bbe4c2d2f6e0e47ca60203452f5d6106ddf6e1d765a193d9cbe146ceeb79ac1cb485ed5f5b37" +
        "913a8cf5857eff00a94142434445464748494a4b4c4d4e4f505152535455565758595a5b5c5d5e5f60010404" +
        "010302000a0c60e316000000000006",
    );
  });

  it("matches the create-then-transfer golden", () => {
    const tx = SolanaTransactionBuilder.buildSplTransferBytes({ ...spl, createDestinationAccount: true });
    expect(hex(tx)).toBe(
      "0100000000000000000000000000000000000000000000000000000000000000000000000000000000000000" +
        "000000000000000000000000000000000000000000010005087e8c088760bfde1dddcf32c17f209b8242ee52" +
        "aaf131facd88d0ea2c6d0b06f2b6cf86c040eaa718bcca6c81c5e6de2d9268577c8dd1bf41607975c62e9684" +
        "a7d3ea8cf5acaca8cd05207512175c43cef54a5dd99ede20a16b55253738f397dc3b6a27bcceb6a42d62a3a8" +
        "d02a6f0d73653215771de243a63ac048a18b59da29c6fa7af3bedbad3a3d65f36aabc97431b1bbe4c2d2f6e0" +
        "e47ca60203452f5d6100000000000000000000000000000000000000000000000000000000000000008c9725" +
        "8f4e2489f1bb3d1029148e0d830b5a1399daff1084048e7bd8dbe9f85906ddf6e1d765a193d9cbe146ceeb79" +
        "ac1cb485ed5f5b37913a8cf5857eff00a94142434445464748494a4b4c4d4e4f505152535455565758595a5b" +
        "5c5d5e5f6002060600010304050701010704020401000a0c60e316000000000006",
    );
  });

  it("appends the System Program last for a sponsored transfer, without repeating it", () => {
    const plain = SolanaTransactionBuilder.buildSplTransferBytes({ ...spl, createDestinationAccount: false });
    const sponsored = SolanaTransactionBuilder.buildSplTransferBytes({
      ...spl,
      createDestinationAccount: false,
      extraReadonlyKeys: [SolanaPrograms.system],
    });
    expect([plain[67], plain[68]]).toEqual([2, 5]);
    expect([sponsored[67], sponsored[68]]).toEqual([3, 6]);
    expect(sponsored.subarray(65 + 4 + 5 * 32, 65 + 4 + 6 * 32).every((b) => b === 0)).toBe(true);
    expect(sponsored.length).toBe(plain.length + 32);

    const withCreate = SolanaTransactionBuilder.buildSplTransferBytes({
      ...spl,
      createDestinationAccount: true,
    });
    const withCreateSponsored = SolanaTransactionBuilder.buildSplTransferBytes({
      ...spl,
      createDestinationAccount: true,
      extraReadonlyKeys: [SolanaPrograms.system],
    });
    expect(hex(withCreateSponsored)).toBe(hex(withCreate));
  });

  it("encodes TransferChecked data", () => {
    expect([...SolanaPrograms.transferCheckedData(1_500_000n, 6)]).toEqual([
      12, 0x60, 0xe3, 0x16, 0, 0, 0, 0, 0, 6,
    ]);
  });

  it("decodes what it builds", () => {
    const tx = SolanaTransactionBuilder.buildSplTransferBytes({ ...spl, createDestinationAccount: true });
    expect(SolanaTransactionDecoder.decodeTokenTransfer(hex(tx))).toEqual({
      owner: spl.owner,
      source: spl.source,
      destination: spl.destination,
      destinationOwner: spl.destinationOwner,
      mint: spl.mint,
      rawAmount: 1_500_000n,
      decimals: 6,
    });
    expect(SolanaTransactionDecoder.decodeTransfer(hex(tx))).toBeUndefined();

    const native = SolanaTransactionBuilder.buildTransferBytes(
      spl.owner,
      spl.destinationOwner,
      42n,
      spl.recentBlockhash,
    );
    expect(SolanaTransactionDecoder.decodeTransfer(hex(native))).toEqual({
      from: spl.owner,
      to: spl.destinationOwner,
      lamports: 42n,
    });
    expect(SolanaTransactionDecoder.decodeTransfer("not a transaction")).toBeUndefined();
  });
});

describe("SolanaProgramAddress", () => {
  it("derives the known USDC associated token account", async () => {
    expect(
      await SolanaProgramAddress.associatedTokenAddress(
        "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM",
        "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
        SolanaPrograms.splToken,
      ),
    ).toBe("FGETo8T8wMcN2wCjav8VK6eh3dLk63evNDPxzLSJra8B");
  });
});

const FIX = {
  owner: "3mhBCgFYhFCAV7LFARCcLuLsQLsyErTRc2axkGJrf8UG",
  collateral: "2h5mCXyirbPJZbjGcWf4PTpcA6M7qZ5UCRaWysHjnx31",
  deposit: "BQyZJNaF2D5EmiH1Zca6HAfn86vqQURartoWb12KG8Ss",
  coordinator: "FF3tTZ91aRu7XdGc4XK6V7MkDyStJ5ZY2fG4ZKLqFgL5",
  programId: "A7oUtbpm2pYNeZGNjit9GCGcAQViBbPCuLEnMbu2h15o",
  mint: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
  collateralData:
    "Ey1jHcQy5HWnOHdO2T7CRNZhoZwZh0GwPo0mfagjVsGsGY2fH2KNQdOdA0tPmQtwpGjhDAwipRkO8lD4NVfOJV" +
    "/RXV0o8Rpe/xAAAABDb2xsYXRlcmFsU29sYW5hAAAAACkqW0Gb6ozWxe84Me0JM3doSAivumoFOfoMu8/P1wIJ" +
    "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  coordinatorData:
    "6oU9jK0DCrzAoMFbwn0Q6d70hJIK+xVVS4OxJMbo8DRXrUOATrTXxfui23QolaNZqiC5e3ewk/8MoAZzSNsL9t" +
    "bAQuHebigSnnRMcds6qirVTZcs6HKcRHzH1X4n9VGUYjoe3yFFLRzbsSbOmUylDJFRAmO2VHDQYCYlBDbv92RQ" +
    "WtrjlmDjgMgBAAAAdExx2zqqKtVNlyzocpxEfMfVfif1UZRiOh7fIUUtHNsBAAAAdExx2zqqKtVNlyzocpxEfM" +
    "fVfif1UZRiOh7fIUUtHNs=",
  adminSignature: {
    salt: "TQQ0CmdE6fdJzi6aFl6X68AKTETgYWKmPuoKvWpBb5w=",
    signature: "TRMC8nouPBXzhc4sisYiotNfEbsHApGGr11A7axFYu1rMVKpwZ6iC6XoUfuS7Rywq/0sEDGLtUbFM9DRiSVZAw==",
    expiresAt: "2026-07-24T16:54:51.000Z",
  },
  goldenTx:
    "010000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000" +
    "00000000000000000000000000000000000100070c292a5b419bea8cd6c5ef3831ed093377684808afba6a0539fa0cbb" +
    "cfcfd7020919204dc2efd47006f5f095dfcfff8c2811bdb39f9bd6e7ea149dc2036ea28e589ab92d4c9217f2ea4521db" +
    "018240fdf2b101512b607ae3e0a1346634f799dcf05fe8b40a3afbbe885fda41ee87fa5e3c3c519ae399616b2d492c60" +
    "5ffbe1f9698642eb182389419107cce6e26289dfe20d8884d912cde4a886035373d3351eb1d39d034b4f990b70a468e1" +
    "0c0c22a5190ef250f83557ce255fd15d5d28f11a5e3b442cb3912157f13a933d0134282d032b5ffecd01a2dbf1b77906" +
    "08df002ea706ddf6e1d765a193d9cbe146ceeb79ac1cb485ed5f5b37913a8cf5857eff00a906a7d517187bd16635dad4" +
    "0455fdc2c0c124c68f215675a5dbbacb5f08000000000000000000000000000000000000000000000000000000000000" +
    "0000000000037d46d67c93fbbe12f9428f838d40ff0570744927f48a64fcca70448000000087773927c913f674c8e5fb" +
    "da44d29773d1d3e89532e3aa88de306103d95eca663b442cb3912157f13a933d0134282d032b5ffecd01a2dbf1b77906" +
    "08df002ea7020a00900101003000ffff1000ffff70002000ffff744c71db3aaa2ad54d972ce8729c447cc7d57e27f551" +
    "94623a1edf21452d1cdb4d1302f27a2e3c15f385ce2c8ac622a2d35f11bb07029186af5d40edac4562ed6b3152a9c19e" +
    "a20ba5e851fb92ed1cb0abfd2c10318bb546c533d0d18925590377229dff3a1aca1bf472323ba0cdf247669970593ab8" +
    "f64b31d7e1e74d28e8f40b0b0005010200060304070809380d1940536fb846f10100000000000000db98636a00000000" +
    "4d04340a6744e9f749ce2e9a165e97ebc00a4c44e06162a63eea0abd6a416f9c",
};

describe("Solana collateral withdrawal", () => {
  it("encodes the live-verified coordinator withdraw message", () => {
    const message = SolanaWithdrawMessages.coordinatorWithdrawMessage({
      coordinator: decodeBase58(FIX.coordinator),
      collateral: decodeBase58(FIX.collateral),
      sender: decodeBase58(FIX.owner),
      receiver: decodeBase58(FIX.owner),
      asset: decodeBase58(FIX.mint),
      amountBaseUnits: 1n,
      nonce: 0,
      expiresAtEpochSeconds: 1_784_912_091n,
      salt: b64(FIX.adminSignature.salt),
    });
    expect(hex(message)).toBe("77229dff3a1aca1bf472323ba0cdf247669970593ab8f64b31d7e1e74d28e8f4");
  });

  it("lays out the ed25519 verify instruction", () => {
    const ix = SolanaInstructions.ed25519Verify(filled(0x11), filled(0x22, 64), filled(0x33));
    expect(ix.programId).toBe(SolanaPrograms.ed25519Verify);
    expect(ix.accounts).toEqual([]);
    const d = ix.data;
    const u16 = (o: number) => (d[o] as number) | ((d[o + 1] as number) << 8);
    expect(d.length).toBe(144);
    expect([d[0], d[1]]).toEqual([1, 0]);
    expect([u16(2), u16(4), u16(6), u16(8), u16(10), u16(12), u16(14)]).toEqual([
      48, 0xffff, 16, 0xffff, 112, 32, 0xffff,
    ]);
    expect(d.subarray(16, 48).every((b) => b === 0x11)).toBe(true);
    expect(d.subarray(48, 112).every((b) => b === 0x22)).toBe(true);
    expect(d.subarray(112, 144).every((b) => b === 0x33)).toBe(true);
  });

  it("parses the collateral and coordinator accounts", () => {
    const collateral = SolanaCollateralAccounts.parseSingleSigner(b64(FIX.collateralData));
    expect(collateral && encodeBase58(collateral.coordinator)).toBe(FIX.coordinator);
    expect(collateral?.nonce).toBe(0);
    expect(collateral && encodeBase58(collateral.owner)).toBe(FIX.owner);
    expect(SolanaCollateralAccounts.parseSingleSigner(filled(1, 120))).toBeNull();
    const executors = SolanaCollateralAccounts.parseCoordinatorExecutors(b64(FIX.coordinatorData));
    expect(executors.map(encodeBase58)).toEqual(["8pyuGBnfbCADScManuTtA23mjXmJDbzpgPw2R8tmC6gz"]);
  });

  async function withdrawRpc(collateralProgram: string) {
    const destinationAta = await SolanaProgramAddress.associatedTokenAddress(
      FIX.owner,
      FIX.mint,
      SolanaPrograms.splToken,
    );
    const raw = (owner: string, data: string) => ({ value: { owner, lamports: 1, data: [data, "base64"] } });
    const { fetchFn, calls } = rpcFetch((method, params) => {
      const [addr] = params as [string];
      switch (method) {
        case "getAccountInfo":
          if (addr === FIX.collateral) {
            return raw(collateralProgram, collateralProgram === FIX.programId ? FIX.collateralData : "");
          }
          if (addr === FIX.coordinator) return raw(FIX.programId, FIX.coordinatorData);
          if (addr === FIX.mint) {
            return {
              value: {
                owner: SolanaPrograms.splToken,
                data: { parsed: { type: "mint", info: { decimals: 6 } } },
              },
            };
          }
          if (addr === destinationAta) return raw(SolanaPrograms.splToken, "");
          return { value: null };
        case "getLatestBlockhash":
          return { value: { blockhash: FIX.mint } };
        case "simulateTransaction":
          return { value: { err: null, logs: [] } };
        default:
          throw new Error(`unexpected ${method}`);
      }
    });
    return { rpc: new JsonRpcClient({ fetchFn }), calls };
  }

  async function compose(
    sponsoredFees: boolean,
    deposit: string | null = FIX.deposit,
    collateralProgram = FIX.programId,
  ) {
    const { rpc, calls } = await withdrawRpc(collateralProgram);
    const support = new RainSolanaSupport({ 901: "https://solana.test" }, rpc);
    const transfer = await support.withdrawComposer.composeWithdraw({
      chainId: 901,
      ownerAddress: FIX.owner,
      collateralAddress: FIX.collateral,
      depositAddress: deposit ?? undefined,
      mintAddress: FIX.mint,
      recipientAddress: FIX.owner,
      amountBaseUnits: 1n,
      adminSignature: FIX.adminSignature,
      sponsoredFees,
    });
    return { transfer, methods: calls.map((c) => c.method) };
  }

  it("composes the devnet withdrawal byte for byte and dry-runs it", async () => {
    const { transfer, methods } = await compose(false);
    expect(transfer.transactionHex).toBe(FIX.goldenTx);
    expect(transfer.createsRecipientAccount).toBe(false);
    expect(methods).toContain("simulateTransaction");
  });

  it("skips the dry run when fees are sponsored, with the same bytes", async () => {
    const { transfer, methods } = await compose(true);
    expect(transfer.transactionHex).toBe(FIX.goldenTx);
    expect(methods).not.toContain("simulateTransaction");
  });

  it("refuses a collateral account whose program is not the one behind depositAddress", async () => {
    await expect(compose(false, FIX.deposit, SolanaPrograms.splToken)).rejects.toMatchObject({
      code: "RAIN_102",
      message: expect.stringContaining("depositAddress"),
    });
  });

  it("refuses a Solana withdrawal without depositAddress", async () => {
    await expect(compose(false, null)).rejects.toMatchObject({ code: "RAIN_102" });
  });

  it("withdraws through RainSdk with the provider's sponsorship and golden bytes", async () => {
    const { rpc, calls } = await withdrawRpc(FIX.programId);
    const sent: UnsignedSolanaTransfer[] = [];
    const wallet = mockWallet({
      getWalletAddress: vi.fn(async () => FIX.owner),
      sponsorsFees: () => true,
      sendSolanaTransaction: vi.fn(async (_chainId: number, unsigned: UnsignedSolanaTransfer) => {
        sent.push(unsigned);
        return "sig";
      }),
    });
    const sdk = await RainSdk.builder()
      .rpcEndpoints({ 901: "https://solana.test" })
      .jsonRpcClient(rpc)
      .register({ id: "custom", capabilities: new Set(), create: async () => wallet })
      .build();
    const client = await sdk.provider("custom");
    const signature = await client.withdrawCollateral({
      chainId: 901,
      addresses: {
        proxyAddress: FIX.collateral,
        controllerAddress: FIX.collateral,
        tokenAddress: FIX.mint,
        recipientAddress: FIX.owner,
        depositAddress: FIX.deposit,
      },
      amount: "0.000001",
      decimals: 6,
      adminSignature: FIX.adminSignature,
    });
    expect(signature).toBe("sig");
    expect(sent[0]?.transactionHex).toBe(FIX.goldenTx);
    expect(calls.map((c) => c.method)).not.toContain("simulateTransaction");
  });
});

describe("SolanaTransferComposer", () => {
  const owner = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
  const recipient = "4zvwRjXUKGfvwnParsHAS3HuSVzV5cA4McphgmoCtajS";
  const mint = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
  const source = "FGETo8T8wMcN2wCjav8VK6eh3dLk63evNDPxzLSJra8B";

  function support(opts: { balance: bigint; lamports?: bigint; simulationError?: unknown }) {
    const { fetchFn, calls } = rpcFetch((method, params) => {
      const [addr] = params as [string];
      switch (method) {
        case "getAccountInfo":
          if (addr === mint) {
            return {
              value: {
                owner: SolanaPrograms.splToken,
                data: { parsed: { type: "mint", info: { decimals: 6 } } },
              },
            };
          }
          if (addr === source) {
            return {
              value: {
                owner: SolanaPrograms.splToken,
                data: {
                  parsed: {
                    type: "account",
                    info: { mint, owner, tokenAmount: { amount: opts.balance.toString(), decimals: 6 } },
                  },
                },
              },
            };
          }
          return { value: null };
        case "getBalance":
          return { value: Number(opts.lamports ?? 1_000_000_000n) };
        case "getLatestBlockhash":
          return { value: { blockhash: "5Pk716N113awdSaUDZEPZVi9Zs6hJmG5KCJtp5qQK3LB" } };
        case "simulateTransaction":
          return { value: { err: opts.simulationError ?? null, logs: ["log"] } };
        default:
          throw new Error(`unexpected ${method}`);
      }
    });
    return {
      support: new RainSolanaSupport({ 900: "https://solana.test" }, new JsonRpcClient({ fetchFn })),
      calls,
    };
  }

  it("creates the recipient token account and matches the builder golden", async () => {
    const { support: s, calls } = support({ balance: 2_000_000n });
    const transfer = await s.composeSplTransfer({
      chainId: 900,
      from: owner,
      mint,
      to: recipient,
      amount: "1.5",
    });
    expect(transfer.createsRecipientAccount).toBe(true);
    expect(transfer.transactionHex.endsWith("0a0c60e316000000000006")).toBe(true);
    expect(calls.map((c) => c.method)).toContain("simulateTransaction");
  });

  it("rejects too many decimals, a short balance, and a failed dry run with typed errors", async () => {
    const kinds = async (p: Promise<unknown>) => {
      try {
        await p;
        return "resolved";
      } catch (e) {
        return isRainError(e) ? e.kind : String(e);
      }
    };
    expect(
      await kinds(
        support({ balance: 2_000_000n }).support.composeSplTransfer({
          chainId: 900,
          from: owner,
          mint,
          to: recipient,
          amount: "1.0000001",
        }),
      ),
    ).toBe("invalidAmount");
    expect(
      await kinds(
        support({ balance: 1n }).support.composeSplTransfer({
          chainId: 900,
          from: owner,
          mint,
          to: recipient,
          amount: "1.5",
        }),
      ),
    ).toBe("insufficientTokenBalance");
    expect(
      await kinds(
        support({ balance: 2_000_000n, lamports: 0n }).support.composeSplTransfer({
          chainId: 900,
          from: owner,
          mint,
          to: recipient,
          amount: "1.5",
        }),
      ),
    ).toBe("insufficientFunds");
    expect(
      await kinds(
        support({
          balance: 2_000_000n,
          simulationError: { InstructionError: [0, "x"] },
        }).support.composeSplTransfer({ chainId: 900, from: owner, mint, to: recipient, amount: "1.5" }),
      ),
    ).toBe("transactionSimulationFailed");
    expect(
      await kinds(
        support({ balance: 2_000_000n }).support.composeSplTransfer({
          chainId: 900,
          from: owner,
          mint,
          to: owner,
          amount: "1",
        }),
      ),
    ).toBe("invalidRecipient");
  });

  it("drops only the fee from the requirement when sponsored, and skips the dry run", async () => {
    const { support: s, calls } = support({ balance: 2_000_000n, lamports: 2_039_280n });
    await s.composeSplTransfer({
      chainId: 900,
      from: owner,
      mint,
      to: recipient,
      amount: "1.5",
      sponsoredFees: true,
    });
    expect(calls.map((c) => c.method)).not.toContain("simulateTransaction");
  });

  it("reads native and discovered SPL balances", async () => {
    const { fetchFn } = rpcFetch((method, params) => {
      if (method === "getBalance") return { value: 1_500_000_000 };
      if (method === "getTokenAccountsByOwner") {
        const program = (params[1] as { programId: string }).programId;
        if (program !== SolanaPrograms.splToken) throw new Error("boom");
        const row = (pubkey: string, amount: string) => ({
          pubkey,
          account: { data: { parsed: { info: { mint, owner, tokenAmount: { amount, decimals: 6 } } } } },
        });
        return { value: [row(source, "1000000"), row(recipient, "500000")] };
      }
      throw new Error(`unexpected ${method}`);
    });
    const s = new RainSolanaSupport({ 900: "https://solana.test" }, new JsonRpcClient({ fetchFn }));
    const balances = await s.getBalances(900, owner, [
      { chainId: 900, address: mint, symbol: "USDC", decimals: 6 },
    ]);
    expect(balances.map((b) => [b.symbol, b.formatted])).toEqual([
      ["SOL", "1.5"],
      ["USDC", "1.5"],
    ]);
  });
});
