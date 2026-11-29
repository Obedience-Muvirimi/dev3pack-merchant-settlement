import { Buffer } from "buffer";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import {
  PublicKey,
  SystemProgram,
  TransactionInstruction,
} from "@solana/web3.js";

export const DEVNET_ENDPOINT =
  import.meta.env.VITE_RPC_ENDPOINT || "https://api.devnet.solana.com";
export const DEFAULT_PROGRAM_ID = "8xNxMMmC29qQNfhkNqmvk6ACAaRKYoLbeRKLdZTFLjzu";
export const PROGRAM_ID = new PublicKey(
  import.meta.env.VITE_PROGRAM_ID || DEFAULT_PROGRAM_ID,
);
export const SETTLEMENT_MINT = new PublicKey(
  "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
);
export const DEFAULT_TOKEN_DECIMALS = 6;
export const MERCHANT_CONFIG_ACCOUNT_SIZE = 106;
export const INVOICE_ACCOUNT_SIZE = 182;
export const PAID_EVENT_DISCRIMINATOR = new Uint8Array([
  0xc8, 0xd3, 0xa8, 0xaa, 0x2e, 0x52, 0x53, 0xba,
]);

export type InvoiceStatus = "pending" | "paid" | "cancelled";

export interface InvoiceRecord {
  address: PublicKey;
  merchantConfig: PublicKey;
  id: bigint;
  amount: bigint;
  reference: string;
  status: InvoiceStatus;
  payer: PublicKey;
  createdAt: number;
  paidAt: number;
  cancelledAt: number;
}

export interface MerchantConfigRecord {
  authority: PublicKey;
  mint: PublicKey;
  vault: PublicKey;
}

const textEncoder = new TextEncoder();

function u64le(value: bigint): Uint8Array {
  const bytes = new Uint8Array(8);
  new DataView(bytes.buffer).setBigUint64(0, value, true);
  return bytes;
}

function u32le(value: number): Uint8Array {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value, true);
  return bytes;
}

function joinBytes(...parts: Uint8Array[]): Uint8Array {
  const output = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

function readPublicKey(data: Uint8Array, offset: number): PublicKey {
  return new PublicKey(data.slice(offset, offset + 32));
}

function readU64(data: Uint8Array, offset: number): bigint {
  return new DataView(data.buffer, data.byteOffset, data.byteLength).getBigUint64(
    offset,
    true,
  );
}

function readI64(data: Uint8Array, offset: number): number {
  return Number(
    new DataView(data.buffer, data.byteOffset, data.byteLength).getBigInt64(
      offset,
      true,
    ),
  );
}

export function deriveMerchantConfig(authority: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [textEncoder.encode("merchant"), authority.toBytes()],
    PROGRAM_ID,
  )[0];
}

export function deriveVault(mint: PublicKey, merchantConfig: PublicKey): PublicKey {
  return getAssociatedTokenAddressSync(
    mint,
    merchantConfig,
    true,
    TOKEN_PROGRAM_ID,
    ASSOCIATED_TOKEN_PROGRAM_ID,
  );
}

export function deriveInvoice(
  merchantConfig: PublicKey,
  invoiceId: bigint,
): PublicKey {
  return PublicKey.findProgramAddressSync(
    [
      textEncoder.encode("invoice"),
      merchantConfig.toBytes(),
      u64le(invoiceId),
    ],
    PROGRAM_ID,
  )[0];
}

export function decodeMerchantConfig(data: Uint8Array): MerchantConfigRecord {
  if (data.length < MERCHANT_CONFIG_ACCOUNT_SIZE) {
    throw new Error("Merchant configuration account is shorter than expected.");
  }
  return {
    authority: readPublicKey(data, 8),
    mint: readPublicKey(data, 40),
    vault: readPublicKey(data, 72),
  };
}

export function decodeInvoice(
  address: PublicKey,
  data: Uint8Array,
): InvoiceRecord {
  if (data.length < 61) {
    throw new Error("Invoice account is shorter than expected.");
  }
  const referenceLength = new DataView(
    data.buffer,
    data.byteOffset,
    data.byteLength,
  ).getUint32(56, true);
  const statusOffset = 60 + referenceLength;
  if (referenceLength > 64 || statusOffset + 58 > data.length) {
    throw new Error("Invoice account has an invalid reference length.");
  }
  const statusValue = data[statusOffset];
  if (statusValue > 2) {
    throw new Error("Invoice account has an unknown status.");
  }
  const statuses: InvoiceStatus[] = ["pending", "paid", "cancelled"];
  const timestampOffset = statusOffset + 33;

  return {
    address,
    merchantConfig: readPublicKey(data, 8),
    id: readU64(data, 40),
    amount: readU64(data, 48),
    reference: new TextDecoder().decode(data.slice(60, statusOffset)),
    status: statuses[statusValue],
    payer: readPublicKey(data, statusOffset + 1),
    createdAt: readI64(data, timestampOffset),
    paidAt: readI64(data, timestampOffset + 8),
    cancelledAt: readI64(data, timestampOffset + 16),
  };
}

export function initializeMerchantInstruction(
  authority: PublicKey,
  merchantConfig: PublicKey,
  mint: PublicKey,
  vault: PublicKey,
): TransactionInstruction {
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      { pubkey: authority, isSigner: true, isWritable: true },
      { pubkey: merchantConfig, isSigner: false, isWritable: true },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: vault, isSigner: false, isWritable: true },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: ASSOCIATED_TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.from([0x07, 0x5a, 0x4a, 0x26, 0x63, 0x6f, 0x8e, 0x4d]),
  });
}

export function createInvoiceInstruction(
  authority: PublicKey,
  merchantConfig: PublicKey,
  invoice: PublicKey,
  invoiceId: bigint,
  amount: bigint,
  reference: string,
): TransactionInstruction {
  const referenceBytes = textEncoder.encode(reference);
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      { pubkey: authority, isSigner: true, isWritable: true },
      { pubkey: merchantConfig, isSigner: false, isWritable: false },
      { pubkey: invoice, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.from(joinBytes(
      new Uint8Array([0x9a, 0xaa, 0x1f, 0x87, 0x86, 0x64, 0x9c, 0x92]),
      u64le(invoiceId),
      u64le(amount),
      u32le(referenceBytes.length),
      referenceBytes,
    )),
  });
}

export function settleInvoiceInstruction(
  buyer: PublicKey,
  merchantConfig: PublicKey,
  invoice: PublicKey,
  mint: PublicKey,
  buyerTokenAccount: PublicKey,
  merchantVault: PublicKey,
  amount: bigint,
): TransactionInstruction {
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      { pubkey: buyer, isSigner: true, isWritable: false },
      { pubkey: merchantConfig, isSigner: false, isWritable: false },
      { pubkey: invoice, isSigner: false, isWritable: true },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: buyerTokenAccount, isSigner: false, isWritable: true },
      { pubkey: merchantVault, isSigner: false, isWritable: true },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
    ],
    data: Buffer.from(joinBytes(
      new Uint8Array([0x9e, 0x15, 0x1e, 0x06, 0x66, 0x04, 0xb0, 0x55]),
      u64le(amount),
    )),
  });
}

export function cancelInvoiceInstruction(
  authority: PublicKey,
  merchantConfig: PublicKey,
  invoice: PublicKey,
): TransactionInstruction {
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      { pubkey: authority, isSigner: true, isWritable: false },
      { pubkey: merchantConfig, isSigner: false, isWritable: false },
      { pubkey: invoice, isSigner: false, isWritable: true },
    ],
    data: Buffer.from([0x58, 0x9e, 0x36, 0x31, 0x35, 0x1a, 0x5c, 0x44]),
  });
}

export function formatTokenAmount(
  amount: bigint,
  decimals: number,
  grouped = true,
): string {
  const scale = 10n ** BigInt(decimals);
  const whole = amount / scale;
  const fraction = (amount % scale)
    .toString()
    .padStart(decimals, "0")
    .replace(/0+$/, "");
  const wholeText = grouped ? whole.toLocaleString("en-US") : whole.toString();
  return fraction ? `${wholeText}.${fraction}` : wholeText;
}

export function parseTokenAmount(value: string, decimals: number): bigint {
  const trimmed = value.trim();
  if (!/^\d+(?:\.\d+)?$/.test(trimmed)) {
    throw new Error("Enter a positive token amount using digits and a decimal point.");
  }
  const [whole, fraction = ""] = trimmed.split(".");
  if (fraction.length > decimals) {
    throw new Error(`This mint supports up to ${decimals} decimal places.`);
  }
  const amount =
    BigInt(whole) * 10n ** BigInt(decimals) +
    BigInt((fraction + "0".repeat(decimals)).slice(0, decimals) || "0");
  if (amount <= 0n) {
    throw new Error("Invoice amount must be greater than zero.");
  }
  if (amount > 18_446_744_073_709_551_615n) {
    throw new Error("Invoice amount exceeds the on-chain u64 limit.");
  }
  return amount;
}

export function explorerTransactionUrl(signature: string): string {
  return `https://explorer.solana.com/tx/${signature}?cluster=devnet`;
}

export function explorerAddressUrl(address: string): string {
  return `https://explorer.solana.com/address/${address}?cluster=devnet`;
}
