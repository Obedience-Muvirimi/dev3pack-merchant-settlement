# Dev3pack Merchant Settlement

An Anchor program for merchant-specific, fixed-amount SPL Token invoices. A merchant registers one classic SPL mint and receives payments into an associated token account (ATA) owned by the merchant configuration PDA. Settlement uses `TransferChecked`; the token transfer and invoice state transition are atomic.

Devnet tokens are for testing and do not represent real USDC or monetary value. Configure the intended Devnet mint explicitly; never rely on a token's name or symbol.

## Architecture

- `src/` contains the Devnet merchant dashboard, buyer checkout, and browser-side Anchor instruction builders.
- `programs/merchant_settlement/src/lib.rs` exposes the Anchor program entrypoints.
- `state.rs`, `errors.rs`, and `events.rs` define account state, custom errors, and reconciliation events.
- `instructions/` contains one context and handler per instruction.
- `migrations/deploy.ts` is intentionally limited to provider setup; merchant initialization requires a merchant-selected mint and is performed by the application.
- `MerchantConfig` PDA: `[b"merchant", authority_pubkey]`.
- Merchant vault: classic SPL ATA for `merchant_config` and the selected mint.
- `Invoice` PDA: `[b"invoice", merchant_config_pubkey, invoice_id.to_le_bytes()]`.
- Invoice IDs are supplied by the merchant. ID `0` is valid; the PDA prevents reuse.
- Invoice references are non-empty UTF-8 strings of at most 64 bytes.
- Allowed state transitions are `Pending -> Paid` and `Pending -> Cancelled`.
- Settlement emits `InvoicePaid`; transaction signatures belong to confirmed Solana transaction metadata, not invoice state.

Instructions: `initialize_merchant()`, `create_invoice(invoice_id, amount, reference)`, `settle_invoice(amount)`, and `cancel_invoice()`.

## Build and test on Windows

Use Ubuntu in WSL for Solana/Anchor commands. The Windows checkout is available at `/mnt/c/Users/Batsi/Desktop/dev3pack-merchant-settlement`.

```bash
cd /mnt/c/Users/Batsi/Desktop/dev3pack-merchant-settlement
npm install
cargo test
anchor test
```

`anchor test` builds and deploys to a temporary local validator, then runs the TypeScript integration suite. It exercises merchant/vault initialization, exact payment, under/overpayment, replay, invalid mint/owner/vault, insufficient funds and rollback, invoice ID uniqueness, reference and zero-amount checks, cancellation authorization and terminal states, timestamps, and `u64::MAX` invoice storage.

If the SBF toolchain reports a missing or corrupted platform-tools installation, repair it and retry:

```bash
cargo build-sbf --force-tools-install
anchor build
anchor test
```

## Devnet deployment

First verify the configured program ID matches the keypair you control:

```bash
solana config set --url devnet
solana address
anchor keys list
```

If you do not already have the matching program keypair, create one and sync its public key into `declare_id!` and `Anchor.toml` (this changes the program ID):

```bash
mkdir -p target/deploy
solana-keygen new --no-bip39-passphrase -o target/deploy/merchant_settlement-keypair.json
anchor keys sync
```

Keep the program keypair private and do not commit it. Then build and deploy:

```bash
anchor build
solana config set --url https://api.devnet.solana.com
solana address
```

Fund the displayed wallet address using the [Solana Devnet Faucet](https://faucet.solana.com/), then run:

```bash
solana balance
anchor deploy --provider.cluster devnet
```

## Web app

The React/Vite app connects to Solana Devnet, creates fixed-amount invoices, and settles them using the configured classic SPL mint. Start it with:

```bash
npm run dev
```

By default the app uses the program ID from `lib.rs` and settlement mint `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU`. The program must be deployed to Devnet before creating invoices or settling them. If the deployed ID differs, set `VITE_PROGRAM_ID` to that address and restart Vite. Optionally set `VITE_RPC_ENDPOINT` to a Devnet RPC URL. A ZAR display reference is optional, manually entered, and never converted or sent on-chain.

### Five-step Devnet demo

1. Open the app on Devnet, connect the merchant wallet, and show the selected settlement mint.
2. Create an invoice with a token amount, order reference, and optional ZAR display reference; show the pending ledger entry.
3. Copy the generated payment link and open it as the buyer; point out that the token amount is exact and the ZAR figure is display-only.
4. Connect a funded buyer wallet, approve the payment, and show the wallet prompt followed by Devnet confirmation and the explorer link.
5. Return to the merchant ledger, show the paid status, then export settled invoices to CSV.

## Handoff

- Current program ID: `8xNxMMmC29qQNfhkNqmvk6ACAaRKYoLbeRKLdZTFLjzu`.
- Program-owned account sizes include the 8-byte Anchor discriminator: `MerchantConfig` 106 bytes, `Invoice` 182 bytes.
- Merchant config stores authority, settlement mint, vault, canonical bump, and schema version.
- Invoice stores merchant, `u64` ID and base-unit amount, bounded reference, status, payer, lifecycle timestamps, and canonical bump.
- The program accepts only the original SPL Token Program. It does not implement withdrawals, refunds, Token-2022, partial payments, or invoice edits.
