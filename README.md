# Patala - Merchant Settlement

Patala is a Solana merchant settlement demo for creating fixed-amount, merchant-specific invoices and settling them with a Devnet SPL Token mint. The merchant creates an invoice in the browser, shares a checkout link, and the buyer pays the exact on-chain amount. The SPL Token transfer and invoice state change happen atomically in the Anchor program.

The default settlement asset is configured in the app as a classic SPL mint at:

- Mint: `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU`
- Program: `8xNxMMmC29qQNfhkNqmvk6ACAaRKYoLbeRKLdZTFLjzu`
- Network: Solana Devnet

Devnet tokens have no real monetary value. The app and documentation refer to the configured Devnet mint as USDC only for a consistent demo label; the mint address is the source of truth.

## Product behavior

### Merchant workspace

- Connect a supported wallet through the Phantom wallet adapter.
- The app derives a merchant configuration PDA from the connected wallet.
- Creating the first invoice initializes the merchant configuration and its merchant-controlled token vault, or verifies an existing configuration.
- Create invoices with:
  - A positive token amount with up to six decimal places.
  - A non-empty order reference of 1-64 UTF-8 bytes.
  - An optional ZAR display reference.
- Copy or open a shareable checkout link.
- View pending, paid, and cancelled invoices in a live ledger.
- Cancel only pending invoices.
- Export paid invoices and their available transaction signatures to CSV.
- Refresh the ledger from Solana every 15 seconds and after confirmed log activity.

The ZAR display reference is browser-only metadata stored in `localStorage`. It is shown for context, never interpreted as an exchange rate, and is not included in the on-chain invoice.

### Buyer checkout

- Open `?invoice=<invoice-public-key>` to load an invoice directly from Devnet.
- Confirm that the invoice, merchant, mint, and vault match the configured app values.
- Connect a buyer wallet.
- The app creates the buyer's associated token account if it does not already exist.
- Approve one `TransferChecked` transaction for the exact invoice amount.
- The invoice becomes paid only after the confirmed transaction updates it on-chain.
- Paid checkouts display the transaction link from Solana Explorer.
- Merchants and buyers need native Devnet SOL for transaction fees and any new accounts' rent; USDC cannot cover these costs.

Browser signatures, ZAR display values, and local metadata are convenience data. Solana account state is authoritative.

## Full on-chain specification

### Supported instructions

| Instruction | Inputs | Result |
| --- | --- | --- |
| `initialize_merchant` | Settlement mint and wallet authority | Creates the merchant PDA and associated token vault |
| `create_invoice` | `u64` invoice ID, `u64` base-unit amount, UTF-8 reference | Creates a unique pending invoice PDA |
| `settle_invoice` | Exact invoice amount in base units | Transfers tokens and changes the invoice to `Paid` |
| `cancel_invoice` | No payment parameters | Changes a pending invoice to `Cancelled` |

### Account model

`MerchantConfig` PDA:

```text
[b"merchant", merchant_authority_pubkey]
```

It stores:

- Merchant authority public key
- Settlement mint public key
- Merchant vault public key
- PDA canonical bump
- Configuration schema version

The merchant vault is a classic SPL Associated Token Account owned by the merchant configuration PDA. It is derived for the configured settlement mint and the original SPL Token Program.

`Invoice` PDA:

```text
[b"invoice", merchant_config_pubkey, invoice_id.to_le_bytes()]
```

Each invoice stores:

- Merchant configuration public key
- `u64` invoice ID
- `u64` amount in mint base units
- UTF-8 reference
- Status
- Payer public key
- Created, paid, and cancelled Unix timestamps
- PDA canonical bump

The invoice ID is supplied by the merchant. `0` is valid, but an invoice PDA can be initialized only once. Replay is prevented because the invoice account already exists.

### State and payment rules

- Invoice status values are `Pending`, `Paid`, and `Cancelled`.
- Allowed transitions are:
  - `Pending -> Paid`
  - `Pending -> Cancelled`
- Terminal states cannot be changed or paid again.
- Only the merchant authority may create or cancel invoices for its merchant PDA.
- Invoice creation requires an amount greater than zero.
- Reference strings must be non-empty and at most 64 UTF-8 bytes.
- Settlement requires the supplied amount to exactly equal the invoice amount.
- The buyer must sign, own the buyer token account, and use the configured mint.
- Settlement uses `TransferChecked` with the mint's actual decimals.
- The merchant vault must equal the vault stored in the merchant configuration and must be the mint-specific associated token account owned by the merchant PDA.
- A transfer failure rolls back the complete transaction, including any invoice state update.
- Only the original `TOKEN_PROGRAM_ID` is accepted. Token-2022 is outside the supported scope.

### Events and timestamps

The program emits:

- `InvoiceCreated`
- `InvoicePaid`
- `InvoiceCancelled`

`InvoicePaid` is the evidence used by the checkout and ledger to link a confirmed payment to an invoice. The browser scans confirmed transaction metadata for the paid-event discriminator and obtains the transaction signature for the explorer and CSV export.

The transaction signature is not stored in the invoice account. It is derived from confirmed Solana transaction history and cached in browser `localStorage` when available.

## Account sizes

Anchor discriminators are included in the sizes:

| Account | Size |
| --- | ---: |
| `MerchantConfig` | 106 bytes |
| `Invoice` | 182 bytes |

The merchant configuration stores authority, mint, vault, bump, and schema version. The invoice layout stores merchant, ID, amount, reference, status, payer, timestamps, and bump.

## Source layout

```text
src/
  App.tsx         React wallet, merchant ledger, checkout, and CSV export UI
  chain.ts        Public-key derivation, account decoding, and instruction builders
  main.tsx        Solana wallet and RPC providers
  styles.css     Application styles
programs/
  merchant_settlement/
    src/
      lib.rs                    Anchor entrypoints and unit checks
      state.rs                  Account types and schema sizes
      errors.rs                 Program error codes
      events.rs                 Reconciliation event types
      instructions/             Instruction contexts and handlers
tests/
  merchant_settlement.ts         TypeScript integration tests
migrations/
  deploy.ts                      Provider setup only
```

`migrations/deploy.ts` does not initialize a merchant because that operation requires a merchant-selected mint and authority. The React app performs merchant initialization and invoice creation together.

## Prerequisites

For the browser app:

- Node.js 18 or newer
- npm
- A Solana wallet browser extension, with the Devnet cluster selected

For Anchor tests and deployment:

- Rust and Cargo
- Solana CLI
- Anchor CLI
- Ubuntu through WSL is recommended on Windows

On Windows, use an Ubuntu/WSL shell for Solana and Anchor commands. The repo can be reached through `/mnt/c/...`, for example:

```bash
cd /mnt/c/Users/Batsi/Desktop/dev3pack-merchant-settlement
```

Install the JavaScript dependencies:

```bash
npm install
```

## Run the web app

Start the Vite development server:

```bash
npm run dev
```

Open the URL printed by Vite, normally `http://localhost:5173/`.

The app uses this default configuration:

```text
VITE_PROGRAM_ID=8xNxMMmC29qQNfhkNqmvk6ACAaRKYoLbeRKLdZTFLjzu
VITE_RPC_ENDPOINT=https://api.devnet.solana.com
```

To use another deployed program or RPC provider, create `.env.local` in the repository root:

```dotenv
VITE_PROGRAM_ID=YOUR_DEVNET_PROGRAM_ID
VITE_RPC_ENDPOINT=https://your-devnet-rpc.example
```

Restart Vite after changing environment variables.

The configured mint is fixed in `src/chain.ts` and is not currently an environment variable. For a different mint, update `SETTLEMENT_MINT` and the app UI labels consistently.

Production-style build:

```bash
npm run build
npm run preview
```

## Deploy on Vercel

The repository includes `vercel.json` for Vite builds and client-side routing.

1. Import `Obedience-Muvirimi/dev3pack-merchant-settlement` into Vercel.
2. Keep the framework preset as `Vite`.
3. Set the production environment variables:

```text
VITE_PROGRAM_ID=8xNxMMmC29qQNfhkNqmvk6ACAaRKYoLbeRKLdZTFLjzu
VITE_RPC_ENDPOINT=https://api.devnet.solana.com
```

4. Deploy the project.
5. Redeploy after changing `VITE_*` variables. Vite embeds them at build time.

The live app may use a public or private Devnet RPC. The public Solana RPC is suitable for demos but can be rate-limited. A Vercel deployment without `VITE_RPC_ENDPOINT` uses `https://api.devnet.solana.com` automatically.

Invoice payment links use query parameters, for example:

```text
https://patala-merchant-settlement.vercel.app/?invoice=<invoice-address>
```

No server route or API key is required for checkout. The deployment must remain public for static assets and wallet-browser RPC calls must be allowed by the configured RPC provider.

## Run tests

Run Rust account-size and reference checks:

```bash
cargo test
```

Use WSL for the Solana toolchain. Run the complete Anchor integration suite against the temporary local validator:

```bash
anchor test
```

The npm test script can also be invoked directly after a local validator and deployed test program are available:

```bash
npm test
```

The integration suite covers:

- Merchant and vault initialization
- Exact payment
- Underpayment and overpayment
- Replay and duplicate invoice IDs
- Invalid mint, buyer account, owner, and merchant vault
- Insufficient funds and transaction rollback
- Reference and zero-amount validation
- Cancellation authorization and terminal states
- Timestamps
- Maximum `u64` invoice storage

If SBF platform tools are missing or corrupted:

```bash
cargo build-sbf --force-tools-install
anchor build
anchor test
```

## Deploy to Devnet

Verify that the configured program ID is the public key for the keypair you control:

```bash
solana config set --url devnet
solana address
anchor keys list
```

If the program keypair does not exist, create it and synchronize the program ID:

```bash
mkdir -p target/deploy
solana-keygen new --no-bip39-passphrase -o target/deploy/merchant_settlement-keypair.json
anchor keys sync
```

Do not commit `target/deploy/merchant_settlement-keypair.json` or any private key.

Build and deploy:

```bash
anchor build
solana config set --url https://api.devnet.solana.com
solana address
```

Fund the displayed wallet through the [Solana Devnet Faucet](https://faucet.solana.com/), then deploy:

```bash
solana balance
anchor deploy --provider.cluster devnet
```

If `declare_id!`, `Anchor.toml`, or the browser environment use different program IDs, the app, deployed program, and on-chain PDAs will not agree. Keep all of them synchronized.

## Five-step Devnet demo

1. Open Patala and connect a merchant wallet.
2. Confirm the displayed Devnet mint and create an invoice with a positive amount and order reference.
3. Copy the generated payment link and open it as the buyer.
4. Connect a funded buyer wallet, approve the exact token transfer, and wait for confirmed status.
5. Return to the merchant ledger and show the Paid state, then export settled invoices to CSV.

For testing, ensure the merchant and buyer wallets have native Devnet SOL for fees and account rent, as well as a balance of the configured Devnet mint where needed. The app creates merchant and buyer token accounts when required, but it does not fund wallets. The app checks available SOL before submitting and reports the shortfall.

## Scope and limitations

Patala deliberately does not implement:

- Withdrawals or merchant claims
- Refunds
- Partial payments
- Invoice editing
- Token-2022
- Fiat exchange-rate conversion
- Server-side invoice storage
- Production authentication
- Real-world stablecoin issuance or custody

Browser-only ZAR display values and cached transaction signatures are not an authoritative ledger. Use on-chain account state and Solana transaction history for reconciliation.
