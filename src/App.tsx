import {
  ACCOUNT_SIZE,
  ASSOCIATED_TOKEN_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
  getAccount,
  getMint,
} from "@solana/spl-token";
import { WalletReadyState } from "@solana/wallet-adapter-base";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { useWalletModal } from "@solana/wallet-adapter-react-ui";
import {
  Connection,
  PublicKey,
  Transaction,
} from "@solana/web3.js";
import {
  type FormEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import {
  DEFAULT_TOKEN_DECIMALS,
  INVOICE_ACCOUNT_SIZE,
  MERCHANT_CONFIG_ACCOUNT_SIZE,
  PAID_EVENT_DISCRIMINATOR,
  PROGRAM_ID,
  SETTLEMENT_MINT,
  cancelInvoiceInstruction,
  createInvoiceInstruction,
  decodeInvoice,
  decodeMerchantConfig,
  deriveInvoice,
  deriveMerchantConfig,
  deriveVault,
  explorerAddressUrl,
  explorerTransactionUrl,
  formatTokenAmount,
  initializeMerchantInstruction,
  parseTokenAmount,
  settleInvoiceInstruction,
  type InvoiceRecord,
} from "./chain";

interface InvoiceMetadata {
  zarDisplay?: string;
  createdSignature?: string;
  paidSignature?: string;
}

type MetadataMap = Record<string, InvoiceMetadata>;
type PaymentState = "idle" | "awaiting" | "confirming" | "settled" | "error";

const META_STORAGE_KEY = "patala-invoice-metadata-v1";

function WalletInstallNotice({ onDismiss }: { onDismiss: () => void }) {
  return (
    <div className="notice notice-warning wallet-connection-notice" role="alert">
      <WarningIcon />
      <span>
        Phantom is not detected in this browser.{" "}
        <a href="https://phantom.app/download" target="_blank" rel="noreferrer">
          Install Phantom
        </a>
        , unlock your wallet, then reload this page and connect again.
      </span>
      <button aria-label="Dismiss wallet notice" onClick={onDismiss}>×</button>
    </div>
  );
}

function readMetadata(): MetadataMap {
  try {
    const serialized = window.localStorage.getItem(META_STORAGE_KEY);
    if (!serialized) return {};
    const parsed: unknown = JSON.parse(serialized);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as MetadataMap;
    }
    console.error("Stored invoice metadata is not an object.");
  } catch (error) {
    console.error("Could not read stored invoice metadata.", error);
  }
  return {};
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  return "The request could not be completed. Check your wallet and Devnet connection.";
}

function isBlockhashExpiryError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === "TransactionExpiredBlockheightExceededError" ||
      /block height exceeded|blockhash not found/i.test(error.message))
  );
}

function shorten(value: string, start = 5, end = 5): string {
  return `${value.slice(0, start)}...${value.slice(-end)}`;
}

function dateText(seconds: number): string {
  if (!seconds) return "—";
  return new Date(seconds * 1000).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

function csvCell(value: string | number): string {
  const text = String(value);
  return `"${text.replace(/"/g, '""')}"`;
}

function hasPaidEvent(logMessages: string[] | null | undefined): boolean {
  return Boolean(
    logMessages?.some((line) => {
      if (!line.startsWith("Program data: ")) return false;
      const payload = line.slice("Program data: ".length);
      try {
        const bytes = Uint8Array.from(atob(payload), (character) =>
          character.charCodeAt(0),
        );
        return PAID_EVENT_DISCRIMINATOR.every(
          (byte, index) => bytes[index] === byte,
        );
      } catch {
        return false;
      }
    }),
  );
}

async function findPaidSignature(
  connection: Connection,
  invoiceAddress: PublicKey,
): Promise<string> {
  const signatures = await connection.getSignaturesForAddress(
    invoiceAddress,
    { limit: 10 },
    "confirmed",
  );
  for (const item of signatures) {
    const transaction = await connection.getTransaction(item.signature, {
      commitment: "confirmed",
      maxSupportedTransactionVersion: 0,
    });
    if (hasPaidEvent(transaction?.meta?.logMessages)) return item.signature;
  }
  return "";
}

function App() {
  const { connection } = useConnection();
  const { wallets, publicKey, connected, sendTransaction, disconnect } = useWallet();
  const { setVisible } = useWalletModal();
  const [programAvailable, setProgramAvailable] = useState<boolean | null>(null);
  const [programMessage, setProgramMessage] = useState("");
  const [appError, setAppError] = useState("");
  const [invoices, setInvoices] = useState<InvoiceRecord[]>([]);
  const [metadata, setMetadata] = useState<MetadataMap>(readMetadata);
  const [amount, setAmount] = useState("");
  const [reference, setReference] = useState("");
  const [zarDisplay, setZarDisplay] = useState("");
  const [creating, setCreating] = useState(false);
  const [cancelling, setCancelling] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [createdInvoice, setCreatedInvoice] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<"invoices" | "demo">("invoices");
  const [walletHelpVisible, setWalletHelpVisible] = useState(false);

  const invoiceQuery = new URLSearchParams(window.location.search).get("invoice");
  function openWallet() {
    const phantom = wallets.find(({ adapter }) => adapter.name === "Phantom");
    if (phantom?.readyState === WalletReadyState.NotDetected) {
      setWalletHelpVisible(true);
      return;
    }
    setWalletHelpVisible(false);
    setVisible(true);
  }

  const merchantConfig = useMemo(
    () => (publicKey ? deriveMerchantConfig(publicKey) : null),
    [publicKey],
  );

  useEffect(() => {
    let active = true;
    connection
      .getAccountInfo(PROGRAM_ID, "confirmed")
      .then((account) => {
        if (!active) return;
        const available = Boolean(account?.executable);
        setProgramAvailable(available);
        setProgramMessage(
          available
            ? ""
            : `Program ${PROGRAM_ID.toBase58()} is not deployed on Devnet. Deploy it or set VITE_PROGRAM_ID to the deployed address.`,
        );
      })
      .catch((error: unknown) => {
        if (!active) return;
        setProgramAvailable(false);
        setProgramMessage(`Could not check the Devnet program: ${errorText(error)}`);
      });
    return () => {
      active = false;
    };
  }, [connection]);

  const refreshInvoices = useCallback(async () => {
    if (!merchantConfig || !programAvailable) {
      setInvoices([]);
      return;
    }
    try {
      const accounts = await connection.getProgramAccounts(PROGRAM_ID, {
        commitment: "confirmed",
        filters: [
          { dataSize: INVOICE_ACCOUNT_SIZE },
          { memcmp: { offset: 8, bytes: merchantConfig.toBase58() } },
        ],
      });
      setInvoices(
        accounts
          .map(({ pubkey, account }) => decodeInvoice(pubkey, account.data))
          .sort((left, right) =>
            left.id === right.id ? 0 : left.id > right.id ? -1 : 1,
          ),
      );
    } catch (error) {
      setAppError(`Could not load the merchant ledger: ${errorText(error)}`);
    }
  }, [connection, merchantConfig, programAvailable]);

  useEffect(() => {
    if (!programAvailable || !merchantConfig) {
      setInvoices([]);
      return;
    }
    void refreshInvoices();
    const intervalId = window.setInterval(() => void refreshInvoices(), 15_000);
    const listenerId = connection.onLogs(
      PROGRAM_ID,
      (event) => {
        if (!event.err) void refreshInvoices();
      },
      "confirmed",
    );
    return () => {
      window.clearInterval(intervalId);
      void connection.removeOnLogsListener(listenerId);
    };
  }, [connection, merchantConfig, programAvailable, refreshInvoices]);

  const settledCount = invoices.filter((invoice) => invoice.status === "paid").length;
  const pendingCount = invoices.filter((invoice) => invoice.status === "pending").length;
  const totalSettled = invoices
    .filter((invoice) => invoice.status === "paid")
    .reduce((sum, invoice) => sum + invoice.amount, 0n);
  const isCheckout = Boolean(invoiceQuery);

  function updateMetadata(address: string, patch: InvoiceMetadata) {
    const next = {
      ...metadata,
      [address]: { ...metadata[address], ...patch },
    };
    setMetadata(next);
    try {
      window.localStorage.setItem(META_STORAGE_KEY, JSON.stringify(next));
    } catch (error) {
      setAppError(
        `Invoice was saved on-chain, but browser-only display details could not be stored: ${errorText(error)}`,
      );
    }
  }

  async function sendAndConfirm(
    transaction: Transaction,
    onSignature?: (signature: string) => void,
    requiredRentLamports = 0,
  ): Promise<string> {
    if (!publicKey) throw new Error("Connect a wallet to continue.");
    transaction.feePayer = publicKey;
    const latestBlockhash = await connection.getLatestBlockhash("confirmed");
    transaction.recentBlockhash = latestBlockhash.blockhash;
    const feeResponse = await connection.getFeeForMessage(
      transaction.compileMessage(),
      "confirmed",
    );
    const feeLamports = feeResponse.value;
    if (feeLamports === null) {
      throw new Error("Could not estimate the Devnet transaction fee. Please try again.");
    }
    const balanceLamports = await connection.getBalance(publicKey, "confirmed");
    const requiredBalanceLamports = feeLamports + requiredRentLamports;
    if (balanceLamports < requiredBalanceLamports) {
      throw new Error(
        `Not enough native Devnet SOL. This transaction needs at least ${formatTokenAmount(
          BigInt(requiredBalanceLamports),
          9,
        )} SOL for fees and account rent; your wallet has ${formatTokenAmount(
          BigInt(balanceLamports),
          9,
        )} SOL. Fund this wallet with Devnet SOL—USDC cannot pay Solana fees or rent—then try again.`,
      );
    }
    const signature = await sendTransaction(transaction, connection, {
      preflightCommitment: "confirmed",
    });
    onSignature?.(signature);
    let confirmation;
    try {
      confirmation = await connection.confirmTransaction(
        { signature, ...latestBlockhash },
        "confirmed",
      );
    } catch (error) {
      if (!isBlockhashExpiryError(error)) throw error;

      let status;
      try {
        status = (
          await connection.getSignatureStatuses([signature], {
            searchTransactionHistory: true,
          })
        ).value[0];
      } catch {
        throw new Error(
          `Devnet could not confirm the transaction before its blockhash expired. Check signature ${signature} in Explorer before retrying.`,
        );
      }

      if (status?.err) {
        throw new Error(
          `Devnet rejected the transaction: ${JSON.stringify(status.err)}`,
        );
      }
      if (
        status?.confirmationStatus === "confirmed" ||
        status?.confirmationStatus === "finalized"
      ) {
        return signature;
      }
      if (status) {
        throw new Error(
          `Transaction ${signature} was submitted but is not confirmed yet. Check its status in Explorer before retrying.`,
        );
      }
      throw new Error(
        `Transaction ${signature} expired before confirmation. If it did not land, try again to sign a fresh transaction.`,
      );
    }
    if (confirmation.value.err) {
      throw new Error(`Devnet rejected the transaction: ${JSON.stringify(confirmation.value.err)}`);
    }
    return signature;
  }

  async function handleCreateInvoice(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setAppError("");
    setCreatedInvoice(null);
    if (!publicKey || !merchantConfig) {
      openWallet();
      return;
    }
    if (!programAvailable) {
      setAppError(programMessage || "The settlement program is unavailable on Devnet.");
      return;
    }
    const referenceBytes = new TextEncoder().encode(reference.trim()).length;
    if (!reference.trim() || referenceBytes > 64) {
      setAppError("Enter an order reference between 1 and 64 UTF-8 bytes.");
      return;
    }
    let baseUnits: bigint;
    try {
      baseUnits = parseTokenAmount(amount, DEFAULT_TOKEN_DECIMALS);
    } catch (error) {
      setAppError(errorText(error));
      return;
    }
    setCreating(true);
    try {
      const invoiceIdBytes = crypto.getRandomValues(new Uint8Array(8));
      const invoiceId = new DataView(invoiceIdBytes.buffer).getBigUint64(0, true);
      const invoiceAddress = deriveInvoice(merchantConfig, invoiceId);
      const configInfo = await connection.getAccountInfo(merchantConfig, "confirmed");
      const vault = deriveVault(SETTLEMENT_MINT, merchantConfig);
      const transaction = new Transaction();
      let requiredRentLamports =
        await connection.getMinimumBalanceForRentExemption(
          INVOICE_ACCOUNT_SIZE,
          "confirmed",
        );
      if (!configInfo) {
        const [merchantConfigRent, vaultRent] = await Promise.all([
          connection.getMinimumBalanceForRentExemption(
            MERCHANT_CONFIG_ACCOUNT_SIZE,
            "confirmed",
          ),
          connection.getMinimumBalanceForRentExemption(ACCOUNT_SIZE, "confirmed"),
        ]);
        requiredRentLamports += merchantConfigRent + vaultRent;
        transaction.add(
          initializeMerchantInstruction(
            publicKey,
            merchantConfig,
            SETTLEMENT_MINT,
            vault,
          ),
        );
      } else {
        if (!configInfo.owner.equals(PROGRAM_ID)) {
          throw new Error("The merchant account is not owned by the configured settlement program.");
        }
        const config = decodeMerchantConfig(configInfo.data);
        if (
          !config.authority.equals(publicKey) ||
          !config.mint.equals(SETTLEMENT_MINT) ||
          !config.vault.equals(vault)
        ) {
          throw new Error("The merchant account is configured for a different wallet or settlement mint.");
        }
      }
      transaction.add(
        createInvoiceInstruction(
          publicKey,
          merchantConfig,
          invoiceAddress,
          invoiceId,
          baseUnits,
          reference.trim(),
        ),
      );
      const signature = await sendAndConfirm(
        transaction,
        undefined,
        requiredRentLamports,
      );
      const address = invoiceAddress.toBase58();
      updateMetadata(address, {
        zarDisplay: zarDisplay.trim(),
        createdSignature: signature,
      });
      setCreatedInvoice(address);
      setAmount("");
      setReference("");
      setZarDisplay("");
      await refreshInvoices();
    } catch (error) {
      setAppError(errorText(error));
    } finally {
      setCreating(false);
    }
  }

  async function handleCancel(invoice: InvoiceRecord) {
    if (!publicKey || !merchantConfig || !programAvailable) return;
    setAppError("");
    setCancelling(invoice.address.toBase58());
    try {
      const transaction = new Transaction().add(
        cancelInvoiceInstruction(publicKey, merchantConfig, invoice.address),
      );
      await sendAndConfirm(transaction);
      await refreshInvoices();
    } catch (error) {
      setAppError(errorText(error));
    } finally {
      setCancelling(null);
    }
  }

  async function lookupPaidSignature(invoice: InvoiceRecord): Promise<string> {
    const knownSignature = metadata[invoice.address.toBase58()]?.paidSignature;
    if (knownSignature) return knownSignature;
    return findPaidSignature(connection, invoice.address);
  }

  async function exportSettledInvoices() {
    const settled = invoices.filter((invoice) => invoice.status === "paid");
    if (settled.length === 0) return;
    setExporting(true);
    setAppError("");
    try {
      const header = [
        "invoice_id",
        "reference",
        "amount",
        "token",
        "zar_display_reference",
        "merchant_config",
        "payer",
        "created_at",
        "paid_at",
        "invoice_address",
        "transaction_signature",
        "explorer_url",
      ];
      const results = await Promise.all(
        settled.map(async (invoice) => {
          const signature = await lookupPaidSignature(invoice);
          const values = [
            invoice.id.toString(),
            invoice.reference,
            formatTokenAmount(invoice.amount, DEFAULT_TOKEN_DECIMALS, false),
            "USDC",
            metadata[invoice.address.toBase58()]?.zarDisplay || "",
            invoice.merchantConfig.toBase58(),
            invoice.payer.toBase58(),
            dateText(invoice.createdAt),
            dateText(invoice.paidAt),
            invoice.address.toBase58(),
            signature,
            signature ? explorerTransactionUrl(signature) : "",
          ];
          return {
            address: invoice.address.toBase58(),
            signature,
            line: values.map(csvCell).join(","),
          };
        }),
      );
      const nextMetadata = { ...metadata };
      let metadataChanged = false;
      for (const result of results) {
        if (result.signature && result.signature !== nextMetadata[result.address]?.paidSignature) {
          nextMetadata[result.address] = {
            ...nextMetadata[result.address],
            paidSignature: result.signature,
          };
          metadataChanged = true;
        }
      }
      if (metadataChanged) {
        setMetadata(nextMetadata);
        try {
          window.localStorage.setItem(META_STORAGE_KEY, JSON.stringify(nextMetadata));
        } catch (error) {
          setAppError(`CSV exported, but transaction details could not be cached in this browser: ${errorText(error)}`);
        }
      }
      const csv = `\uFEFF${[header.map(csvCell).join(","), ...results.map((result) => result.line)].join("\r\n")}`;
      const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `patala-settled-invoices-${new Date().toISOString().slice(0, 10)}.csv`;
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      setAppError(`CSV export failed: ${errorText(error)}`);
    } finally {
      setExporting(false);
    }
  }

  if (isCheckout && invoiceQuery) {
    return (
      <>
        {walletHelpVisible && (
          <WalletInstallNotice onDismiss={() => setWalletHelpVisible(false)} />
        )}
        <CheckoutView
          invoiceAddress={invoiceQuery}
          zarDisplay={new URLSearchParams(window.location.search).get("zar") || ""}
          programAvailable={programAvailable}
          programMessage={programMessage}
          sendAndConfirm={sendAndConfirm}
          onOpenWallet={openWallet}
        />
      </>
    );
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <a className="brand" href={window.location.pathname} aria-label="Patala home">
          <span className="brand-mark"><BrandIcon /></span>
          <span className="brand-copy"><strong>patala</strong><small>MERCHANT SETTLEMENT</small></span>
        </a>
        <div className="topbar-center"><span className="network-dot" /> SOLANA <b>/</b> DEVNET</div>
        <div className="topbar-actions">
          <a className="explorer-link" href={explorerAddressUrl(PROGRAM_ID.toBase58())} target="_blank" rel="noreferrer">
            Program <ArrowIcon />
          </a>
          <button
            className={`wallet-button ${connected ? "connected" : ""}`}
            onClick={() => (connected ? void disconnect() : openWallet())}
          >
            <WalletIcon />
            {connected && publicKey ? shorten(publicKey.toBase58()) : "Connect wallet"}
          </button>
        </div>
      </header>

      <main className="page-wrap">
        <section className="hero">
          <div className="hero-copy">
            <span className="eyebrow"><span className="live-dot" /> SETTLEMENTS, WITHOUT THE WAIT</span>
            <h1>Stablecoin payments.<br /><span>Clear from day one.</span></h1>
            <p>Create precise invoices, share one simple link, and track every settlement on Solana.</p>
            <div className="hero-tags">
              <span><CheckIcon /> USDC on Devnet</span>
              <span><CheckIcon /> Fixed-amount invoices</span>
              <span><CheckIcon /> Merchant-controlled vault</span>
            </div>
          </div>
          <div className="hero-art" aria-hidden="true">
            <div className="orb orb-one" />
            <div className="orb orb-two" />
            <div className="orbit orbit-one" />
            <div className="orbit orbit-two" />
            <div className="hero-token"><span>$</span><small>USDC</small></div>
            <div className="float-card"><span className="float-icon"><CheckIcon /></span><span><b>Settlement confirmed</b><small>Final on Devnet</small></span><i>●</i></div>
            <div className="float-caption">FAST. FINAL. ON-CHAIN.</div>
          </div>
        </section>

        {walletHelpVisible && (
          <WalletInstallNotice onDismiss={() => setWalletHelpVisible(false)} />
        )}
        {programMessage && <div className="notice notice-warning"><WarningIcon /><span>{programMessage}</span></div>}
        {appError && <div className="notice notice-error"><WarningIcon /><span>{appError}</span><button aria-label="Dismiss" onClick={() => setAppError("")}>×</button></div>}

        <div className="section-heading">
          <div>
            <span className="eyebrow muted-eyebrow">YOUR WORKSPACE</span>
            <h2>Merchant overview</h2>
          </div>
          <div className="tab-switch">
            <button className={activeTab === "invoices" ? "selected" : ""} onClick={() => setActiveTab("invoices")}>Invoices</button>
            <button className={activeTab === "demo" ? "selected" : ""} onClick={() => setActiveTab("demo")}>Demo guide</button>
          </div>
        </div>

        {activeTab === "invoices" ? (
          <>
            <section className="stats-grid">
              <StatCard label="Total invoices" value={String(invoices.length).padStart(2, "0")} icon={<InvoiceIcon />} detail="On-chain records" />
              <StatCard label="Awaiting payment" value={String(pendingCount).padStart(2, "0")} icon={<ClockIcon />} detail="Open invoices" />
              <StatCard label="Settled volume" value={`${formatTokenAmount(totalSettled, DEFAULT_TOKEN_DECIMALS)} USDC`} icon={<CheckIcon />} detail={`${settledCount} successful ${settledCount === 1 ? "payment" : "payments"}`} />
            </section>

            <section className="workspace-grid">
              <div className="panel create-panel">
                <div className="panel-header">
                  <div><span className="panel-kicker">GET PAID</span><h3>Create an invoice</h3></div>
                  <span className="panel-icon"><PlusIcon /></span>
                </div>
                <form onSubmit={handleCreateInvoice} className="invoice-form">
                  <label className="field-label" htmlFor="invoice-amount">Invoice amount</label>
                  <div className="amount-field">
                    <input
                      id="invoice-amount"
                      inputMode="decimal"
                      placeholder="0.00"
                      value={amount}
                      onChange={(event) => setAmount(event.target.value)}
                      aria-describedby="amount-help"
                    />
                    <span className="token-pill"><span className="token-mark">$</span> USDC <ChevronIcon /></span>
                  </div>
                  <p className="field-help" id="amount-help">Exact payment amount · up to 6 decimal places</p>

                  <label className="field-label" htmlFor="invoice-reference">Order reference <span>REQUIRED</span></label>
                  <input
                    className="text-input"
                    id="invoice-reference"
                    maxLength={64}
                    placeholder="e.g. ORDER-1042"
                    value={reference}
                    onChange={(event) => setReference(event.target.value)}
                  />
                  <div className="field-meta"><span>Shown to your customer</span><span>{new TextEncoder().encode(reference).length}/64 bytes</span></div>

                  <label className="field-label" htmlFor="zar-reference">ZAR display reference <span>OPTIONAL</span></label>
                  <div className="zar-field"><span>R</span><input id="zar-reference" inputMode="decimal" placeholder="1,850.00" value={zarDisplay} onChange={(event) => setZarDisplay(event.target.value)} /></div>
                  <p className="field-help">Display only. Enter your own reference; no exchange rate is applied.</p>

                  <button className="primary-button create-button" type="submit" disabled={creating || !programAvailable}>
                    {creating ? <><Spinner /> Confirming on Devnet</> : <><PlusIcon /> Create invoice <ArrowIcon /></>}
                  </button>
                  {!connected && <p className="connect-hint">Connect your merchant wallet to create invoices.</p>}
                </form>
                {createdInvoice && (
                  <div className="created-link">
                    <div className="created-check"><CheckIcon /></div>
                    <div className="created-copy"><b>Invoice created</b><span>{shorten(createdInvoice, 9, 8)}</span></div>
                    <button className="icon-button" onClick={() => void copyToClipboard(createShareLink(createdInvoice, metadata[createdInvoice]?.zarDisplay || ""))} aria-label="Copy payment link"><CopyIcon /></button>
                    <a className="icon-button" href={createShareLink(createdInvoice, metadata[createdInvoice]?.zarDisplay || "")} target="_blank" rel="noreferrer" aria-label="Open checkout"><ArrowIcon /></a>
                  </div>
                )}
              </div>

              <div className="panel setup-panel">
                <div className="panel-header">
                  <div><span className="panel-kicker">YOUR SETTLEMENT ROUTE</span><h3>Ready for business</h3></div>
                  <span className="setup-indicator"><span className="live-dot" /> DEVNET</span>
                </div>
                <div className="route-card">
                  <div className="route-row">
                    <span className="route-icon wallet-route"><WalletIcon /></span>
                    <div className="route-detail"><small>MERCHANT WALLET</small><b>{publicKey ? shorten(publicKey.toBase58(), 8, 7) : "Connect to get started"}</b></div>
                    <span className={`route-status ${publicKey ? "route-ok" : ""}`}>{publicKey ? "CONNECTED" : "WAITING"}</span>
                  </div>
                  <div className="route-connector"><span /></div>
                  <div className="route-row">
                    <span className="route-icon token-route"><span>$</span></span>
                    <div className="route-detail"><small>SETTLEMENT ASSET</small><b>USDC <em>· 6 decimals</em></b></div>
                    <span className="route-status route-ok">DEVNET</span>
                  </div>
                  <div className="route-connector"><span /></div>
                  <div className="route-row">
                    <span className="route-icon vault-route"><VaultIcon /></span>
                    <div className="route-detail"><small>MERCHANT VAULT</small><b>{merchantConfig ? shorten(deriveVault(SETTLEMENT_MINT, merchantConfig).toBase58(), 7, 6) : "Created with first invoice"}</b></div>
                    <span className="route-status route-ok">ON-CHAIN</span>
                  </div>
                </div>
                <a className="mint-address" href={explorerAddressUrl(SETTLEMENT_MINT.toBase58())} target="_blank" rel="noreferrer">
                  <span>MINT ADDRESS</span><code>{shorten(SETTLEMENT_MINT.toBase58(), 8, 7)}</code><ArrowIcon />
                </a>
                <p className="setup-note"><ShieldIcon /> Payments settle directly into your program-controlled token vault. Your funds remain on-chain.</p>
              </div>
            </section>

            <section className="panel ledger-panel">
              <div className="panel-header ledger-header">
                <div><span className="panel-kicker">ON-CHAIN ACTIVITY</span><h3>Invoice ledger <span className="ledger-count">{invoices.length}</span></h3></div>
                <div className="ledger-actions">
                  <span className="sync-label"><span className="live-dot" /> LIVE SYNC</span>
                  <button className="secondary-button" onClick={() => void exportSettledInvoices()} disabled={exporting || settledCount === 0}>
                    {exporting ? <Spinner /> : <DownloadIcon />} Export CSV
                  </button>
                </div>
              </div>
              {!connected ? (
                <EmptyState icon={<WalletIcon />} title="Connect your merchant wallet" text="Your invoices will appear here as soon as your wallet is connected." action={<button className="text-action" onClick={openWallet}>Connect wallet <ArrowIcon /></button>} />
              ) : invoices.length === 0 ? (
                <EmptyState icon={<InvoiceIcon />} title="Your ledger starts here" text={programAvailable ? "Create your first invoice and share a payment link with your customer." : "Deploy your program to Devnet, then your invoice activity will show here."} />
              ) : (
                <div className="table-scroll">
                  <table>
                    <thead><tr><th>INVOICE</th><th>REFERENCE</th><th>AMOUNT</th><th>CREATED</th><th>STATUS</th><th>ACTION</th></tr></thead>
                    <tbody>
                      {invoices.map((invoice) => {
                        const address = invoice.address.toBase58();
                        const link = createShareLink(address, metadata[address]?.zarDisplay || "");
                        return (
                          <tr key={address}>
                            <td><a className="invoice-id" href={explorerAddressUrl(address)} target="_blank" rel="noreferrer">#{invoice.id.toString().slice(-8)} <ArrowIcon /></a><small>{shorten(address, 5, 5)}</small></td>
                            <td><span className="reference-cell">{invoice.reference}</span>{metadata[address]?.zarDisplay && <small>ZAR ref. R {metadata[address].zarDisplay}</small>}</td>
                            <td><b className="amount-cell">{formatTokenAmount(invoice.amount, DEFAULT_TOKEN_DECIMALS)} <small>USDC</small></b></td>
                            <td className="date-cell">{dateText(invoice.createdAt)}</td>
                            <td><StatusBadge status={invoice.status} /></td>
                            <td>
                              <div className="row-actions">
                                {invoice.status === "pending" && <button className="icon-button" title="Copy payment link" onClick={() => void copyToClipboard(link)}><CopyIcon /></button>}
                                {invoice.status === "pending" && <a className="icon-button" title="Open checkout" href={link} target="_blank" rel="noreferrer"><ArrowIcon /></a>}
                                {invoice.status === "pending" && <button className="cancel-action" disabled={cancelling === address} onClick={() => void handleCancel(invoice)}>{cancelling === address ? <Spinner /> : "Cancel"}</button>}
                                {invoice.status === "paid" && metadata[address]?.paidSignature && <a className="icon-button" title="View transaction" href={explorerTransactionUrl(metadata[address].paidSignature!)} target="_blank" rel="noreferrer"><ArrowIcon /></a>}
                                {invoice.status === "paid" && !metadata[address]?.paidSignature && <span className="paid-label">SETTLED</span>}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
              {connected && <div className="ledger-footer"><span>Invoice status is read from Solana Devnet.</span><span>{pendingCount} pending <b>·</b> {settledCount} settled</span></div>}
            </section>
          </>
        ) : (
          <DemoGuide />
        )}

        <footer className="footer"><span><span className="footer-mark">P</span> PATALA <b>·</b> BUILT FOR SETTLEMENT</span><span>Solana Devnet <i /> Not real funds</span></footer>
      </main>
    </div>
  );
}

function createShareLink(invoice: string, zar: string): string {
  const url = new URL(window.location.href);
  url.searchParams.set("invoice", invoice);
  if (zar) url.searchParams.set("zar", zar);
  else url.searchParams.delete("zar");
  return url.toString();
}

async function copyToClipboard(value: string) {
  try {
    await navigator.clipboard.writeText(value);
  } catch (error) {
    console.error("Could not copy the payment link.", error);
    window.prompt("Copy this payment link:", value);
  }
}

function CheckoutView({
  invoiceAddress,
  zarDisplay,
  programAvailable,
  programMessage,
  onOpenWallet,
  sendAndConfirm,
}: {
  invoiceAddress: string;
  zarDisplay: string;
  programAvailable: boolean | null;
  programMessage: string;
  sendAndConfirm: (
    transaction: Transaction,
    onSignature?: (signature: string) => void,
    requiredRentLamports?: number,
  ) => Promise<string>;
  onOpenWallet: () => void;
}) {
  const { connection } = useConnection();
  const { publicKey, connected, wallet } = useWallet();
  const [invoice, setInvoice] = useState<InvoiceRecord | null>(null);
  const [config, setConfig] = useState<ReturnType<typeof decodeMerchantConfig> | null>(null);
  const [decimals, setDecimals] = useState(DEFAULT_TOKEN_DECIMALS);
  const [paymentState, setPaymentState] = useState<PaymentState>("idle");
  const [signature, setSignature] = useState("");
  const [signatureError, setSignatureError] = useState("");
  const [loadError, setLoadError] = useState("");
  const [paymentError, setPaymentError] = useState("");

  const address = useMemo(() => {
    try {
      return new PublicKey(invoiceAddress);
    } catch {
      return null;
    }
  }, [invoiceAddress]);

  useEffect(() => {
    if (!address) {
      setLoadError("This payment link contains an invalid invoice address.");
      return;
    }
    if (programAvailable === false) {
      setLoadError(programMessage || "The settlement program is unavailable on Devnet.");
      return;
    }
    if (!programAvailable) return;

    let active = true;
    const loadInvoice = async (data?: Uint8Array) => {
      const accountInfo = data
        ? null
        : await connection.getAccountInfo(address, "confirmed");
      const accountData = data || accountInfo?.data;
      if (!accountData || (accountInfo && !accountInfo.owner.equals(PROGRAM_ID))) {
        throw new Error("Invoice not found on Devnet. Check that the payment link is correct.");
      }
      const record = decodeInvoice(address, accountData);
      const configInfo = await connection.getAccountInfo(record.merchantConfig, "confirmed");
      if (!configInfo || !configInfo.owner.equals(PROGRAM_ID)) {
        throw new Error("The merchant settlement account could not be found.");
      }
      const merchantConfig = decodeMerchantConfig(configInfo.data);
      if (!merchantConfig.mint.equals(SETTLEMENT_MINT)) {
        throw new Error("This invoice does not use the configured Devnet settlement mint.");
      }
      const mintInfo = await getMint(connection, merchantConfig.mint, "confirmed", TOKEN_PROGRAM_ID);
      if (!active) return;
      setInvoice(record);
      setConfig(merchantConfig);
      setDecimals(mintInfo.decimals);
      setLoadError("");
    };
    void loadInvoice().catch((error: unknown) => {
      if (active) setLoadError(errorText(error));
    });
    const listenerId = connection.onAccountChange(
      address,
      (accountInfo) => {
        void loadInvoice(accountInfo.data).catch((error: unknown) => {
          if (active) setLoadError(errorText(error));
        });
      },
      "confirmed",
    );
    return () => {
      active = false;
      void connection.removeAccountChangeListener(listenerId);
    };
  }, [address, connection, programAvailable, programMessage]);

  useEffect(() => {
    if (invoice?.status === "paid") setPaymentState("settled");
  }, [invoice?.status]);

  const paidInvoiceAddress =
    invoice?.status === "paid" ? invoice.address.toBase58() : null;
  useEffect(() => {
    if (!paidInvoiceAddress || signature) return;
    let active = true;
    void findPaidSignature(connection, new PublicKey(paidInvoiceAddress))
      .then((paidSignature) => {
        if (!active) return;
        if (paidSignature) setSignature(paidSignature);
        else setSignatureError("Payment is confirmed. Transaction details are not available yet.");
      })
      .catch((error: unknown) => {
        if (active) setSignatureError(`Payment is confirmed, but its transaction link could not be loaded: ${errorText(error)}`);
      });
    return () => {
      active = false;
    };
  }, [connection, paidInvoiceAddress, signature]);

  async function handlePay() {
    setPaymentError("");
    setSignature("");
    if (!connected || !publicKey) {
      setPaymentState("awaiting");
      onOpenWallet();
      return;
    }
    if (!invoice || !config || !address) {
      setPaymentError("Invoice details are not ready yet.");
      return;
    }
    if (invoice.status !== "pending") {
      setPaymentError(invoice.status === "paid" ? "This invoice has already been paid." : "This invoice has been cancelled.");
      return;
    }

    setPaymentState("awaiting");
    try {
      const buyerTokenAccount = PublicKey.findProgramAddressSync(
        [publicKey.toBuffer(), TOKEN_PROGRAM_ID.toBuffer(), config.mint.toBuffer()],
        ASSOCIATED_TOKEN_PROGRAM_ID,
      )[0];
      const transaction = new Transaction();
      const buyerAccountInfo = await connection.getAccountInfo(buyerTokenAccount, "confirmed");
      let requiredRentLamports = 0;
      if (!buyerAccountInfo) {
        requiredRentLamports =
          await connection.getMinimumBalanceForRentExemption(
            ACCOUNT_SIZE,
            "confirmed",
          );
        transaction.add(
          createAssociatedTokenAccountIdempotentInstruction(
            publicKey,
            buyerTokenAccount,
            publicKey,
            config.mint,
            TOKEN_PROGRAM_ID,
            ASSOCIATED_TOKEN_PROGRAM_ID,
          ),
        );
      } else {
        const buyerAccount = await getAccount(connection, buyerTokenAccount, "confirmed", TOKEN_PROGRAM_ID);
        if (!buyerAccount.owner.equals(publicKey) || !buyerAccount.mint.equals(config.mint)) {
          throw new Error("Your associated token account does not match this invoice's settlement mint.");
        }
      }
      transaction.add(
        settleInvoiceInstruction(
          publicKey,
          invoice.merchantConfig,
          invoice.address,
          config.mint,
          buyerTokenAccount,
          config.vault,
          invoice.amount,
        ),
      );
      setPaymentState("awaiting");
      await sendAndConfirm(transaction, (submittedSignature) => {
        setSignature(submittedSignature);
        setPaymentState("confirming");
      }, requiredRentLamports);
      setInvoice({ ...invoice, status: "paid", payer: publicKey, paidAt: Math.floor(Date.now() / 1000) });
      setPaymentState("settled");
    } catch (error) {
      setPaymentState("error");
      setPaymentError(errorText(error));
    }
  }

  return (
    <div className="checkout-shell">
      <header className="checkout-topbar">
        <a className="brand" href={window.location.pathname} aria-label="Back to Patala">
          <span className="brand-mark"><BrandIcon /></span>
          <span className="brand-copy"><strong>patala</strong><small>SECURE CHECKOUT</small></span>
        </a>
        <div className="checkout-trust"><ShieldIcon /> SOLANA DEVNET</div>
      </header>
      <main className="checkout-main">
        <div className="checkout-intro">
          <span className="eyebrow muted-eyebrow">A SIMPLE, SECURE CHECKOUT</span>
          <h1>Pay your invoice.</h1>
          <p>One exact amount. One on-chain confirmation.</p>
        </div>
        <section className="checkout-card">
          <div className="checkout-merchant">
            <span className="merchant-avatar"><BrandIcon /></span>
            <span><small>PAYING</small><b>{config ? `Merchant · ${shorten(config.authority.toBase58(), 6, 5)}` : "Patala merchant"}</b></span>
            <span className="secure-label"><ShieldIcon /> SECURE</span>
          </div>
          {loadError ? (
            <div className="checkout-error"><WarningIcon /><div><b>Invoice unavailable</b><p>{loadError}</p></div></div>
          ) : !invoice ? (
            <div className="checkout-loading"><Spinner /><span>Loading invoice from Devnet…</span></div>
          ) : (
            <>
              <div className="checkout-amount-block">
                <span>AMOUNT DUE</span>
                <div className="checkout-amount">{formatTokenAmount(invoice.amount, decimals)} <span>USDC</span></div>
                <div className="checkout-network"><span className="network-dot" /> Solana Devnet</div>
                {zarDisplay && <div className="zar-display"><span>ZAR display reference</span><b>R {zarDisplay}</b><small>Provided by the merchant · no conversion applied</small></div>}
              </div>
              <div className="checkout-details">
                <div><span>REFERENCE</span><b>{invoice.reference}</b></div>
                <div><span>INVOICE ID</span><b>#{invoice.id.toString()}</b></div>
                <div><span>MERCHANT VAULT</span><a href={explorerAddressUrl(config?.vault.toBase58() || "")} target="_blank" rel="noreferrer">{config ? shorten(config.vault.toBase58(), 7, 6) : "Loading"} <ArrowIcon /></a></div>
              </div>
              {invoice.status === "paid" || paymentState === "settled" ? (
                <div className="payment-success">
                  <span className="success-icon"><CheckIcon /></span>
                  <b>Payment settled</b>
                  <p>Your payment is confirmed on Solana Devnet.</p>
                  {signature && <a className="primary-button explorer-button" href={explorerTransactionUrl(signature)} target="_blank" rel="noreferrer">View transaction <ArrowIcon /></a>}
                  {!signature && <StatusBadge status="paid" />}
                  {signatureError && <p className="signature-note">{signatureError}</p>}
                </div>
              ) : invoice.status === "cancelled" ? (
                <div className="checkout-error"><WarningIcon /><div><b>Invoice cancelled</b><p>This invoice is no longer accepting payments.</p></div></div>
              ) : (
                <>
                  <div className={`payment-status status-${paymentState}`}>
                    <span className={paymentState === "confirming" ? "spinner-dot" : paymentState === "error" ? "status-error-mark" : "status-waiting"}>
                      {paymentState === "error" ? "!" : paymentState === "confirming" ? <Spinner /> : <WalletIcon />}
                    </span>
                    <span><b>{paymentStatusLabel(paymentState)}</b><small>{paymentStatusDetail(paymentState, wallet?.adapter.name)}</small></span>
                  </div>
                  {paymentError && (
                    <div className="inline-error">
                      <WarningIcon />
                      <span>
                        {paymentError}
                        {signature && (
                          <>
                            {" "}
                            <a
                              href={explorerTransactionUrl(signature)}
                              target="_blank"
                              rel="noreferrer"
                            >
                              Check signature in Explorer
                            </a>
                          </>
                        )}
                      </span>
                    </div>
                  )}
                  <button className="primary-button pay-button" onClick={() => void handlePay()} disabled={paymentState === "confirming"}>
                    {paymentState === "confirming" ? <><Spinner /> Confirming on Devnet</> : connected ? <>Pay {formatTokenAmount(invoice.amount, decimals)} USDC <ArrowIcon /></> : <><WalletIcon /> Connect wallet to pay</>}
                  </button>
                  <p className="checkout-footnote">Your wallet will ask you to approve this exact token transfer. Never share your recovery phrase.</p>
                </>
              )}
            </>
          )}
        </section>
        <div className="checkout-bottom"><span><ShieldIcon /> Payments secured by Solana</span><a href={explorerAddressUrl(PROGRAM_ID.toBase58())} target="_blank" rel="noreferrer">Program details <ArrowIcon /></a></div>
      </main>
      <footer className="checkout-footer">PATALA <b>·</b> DEVNET DEMO <span>Not real funds</span></footer>
    </div>
  );
}

function paymentStatusLabel(state: PaymentState): string {
  if (state === "awaiting") return "Awaiting Wallet";
  if (state === "confirming") return "Confirming on Devnet";
  if (state === "settled") return "Settled";
  if (state === "error") return "Payment error";
  return "Ready to pay";
}

function paymentStatusDetail(state: PaymentState, walletName?: string): string {
  if (state === "awaiting") return walletName ? `Approve the payment in ${walletName}.` : "Connect your wallet to continue.";
  if (state === "confirming") return "Waiting for a confirmed block on Devnet…";
  if (state === "error") return "Review the message below and try again.";
  return "Your wallet will confirm the exact amount.";
}

function StatusBadge({ status }: { status: InvoiceRecord["status"] }) {
  return <span className={`status-badge badge-${status}`}><i />{status}</span>;
}

function StatCard({ label, value, icon, detail }: { label: string; value: string; icon: ReactNode; detail: string }) {
  return <div className="stat-card"><span className="stat-icon">{icon}</span><span className="stat-label">{label}</span><b className="stat-value">{value}</b><span className="stat-detail">{detail}</span></div>;
}

function EmptyState({ icon, title, text, action }: { icon: ReactNode; title: string; text: string; action?: ReactNode }) {
  return <div className="empty-state"><span className="empty-icon">{icon}</span><b>{title}</b><p>{text}</p>{action}</div>;
}

function DemoGuide() {
  const steps = [
    { title: "Connect the merchant", text: "Open the app on Devnet, connect your merchant wallet, and confirm the configured USDC mint and settlement vault." },
    { title: "Create a fixed invoice", text: "Enter an amount and order reference. Add an optional ZAR display reference to show a local price without converting it." },
    { title: "Share the checkout", text: "Copy the generated payment link and open it in a buyer session. The invoice is fetched directly from Solana." },
    { title: "Approve and settle", text: "Connect a funded buyer wallet, approve the exact USDC transfer, then show the confirming state and Devnet explorer transaction." },
    { title: "Reconcile the payment", text: "Return to the merchant ledger, show the Paid badge and event-driven refresh, then download the settled-invoices CSV." },
  ];
  return (
    <section className="panel demo-panel">
      <div className="panel-header"><div><span className="panel-kicker">JUDGE WALKTHROUGH</span><h3>A five-step Devnet demo</h3></div><span className="demo-badge"><span className="live-dot" /> RECORD READY</span></div>
      <p className="demo-intro">A concise end-to-end story: merchant creates, buyer pays, the chain confirms, and the ledger reconciles.</p>
      <ol className="demo-steps">
        {steps.map((step, index) => <li key={step.title}><span className="step-number">0{index + 1}</span><span className="step-line" /><div><b>{step.title}</b><p>{step.text}</p></div><CheckIcon /></li>)}
      </ol>
      <div className="demo-note"><ShieldIcon /><span><b>Demo safety:</b> Devnet tokens are test tokens, not real USDC or monetary value. The ZAR reference is manually entered and never used to calculate the on-chain amount.</span></div>
    </section>
  );
}

function Spinner() { return <span className="spinner" aria-label="Loading" />; }
function BrandIcon() { return <svg viewBox="0 0 32 32" fill="none" aria-hidden="true"><path d="M7 8.5h17.5L9 23.5h16" stroke="currentColor" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" /><path d="M20 8.5h5" stroke="currentColor" strokeWidth="4" strokeLinecap="round" /></svg>; }
function ArrowIcon() { return <svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3.3 12.7 12.5 3.5M4.6 3.5h7.9v7.9" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>; }
function WalletIcon() { return <svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><rect x="2.5" y="4.5" width="15" height="12" rx="2.3" stroke="currentColor" strokeWidth="1.6" /><path d="M3 7h12.7a1.8 1.8 0 0 1 1.8 1.8v.4h-4.1a2 2 0 0 0 0 4h4.1v1" stroke="currentColor" strokeWidth="1.6" /><circle cx="13.4" cy="11.2" r=".8" fill="currentColor" /></svg>; }
function CheckIcon() { return <svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="m3.3 8.1 3.1 3.1 6.4-6.4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>; }
function PlusIcon() { return <svg viewBox="0 0 18 18" fill="none" aria-hidden="true"><path d="M9 3.5v11M3.5 9h11" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>; }
function CopyIcon() { return <svg viewBox="0 0 18 18" fill="none" aria-hidden="true"><rect x="6.3" y="5.8" width="8.2" height="9.2" rx="1.4" stroke="currentColor" strokeWidth="1.4" /><path d="M11.5 5.5V4.2a1.4 1.4 0 0 0-1.4-1.4H4.4A1.4 1.4 0 0 0 3 4.2v6.2a1.4 1.4 0 0 0 1.4 1.4h1.7" stroke="currentColor" strokeWidth="1.4" /></svg>; }
function DownloadIcon() { return <svg viewBox="0 0 18 18" fill="none" aria-hidden="true"><path d="M9 2.8v8.4m0 0 3.1-3.1M9 11.2 5.9 8.1M3.2 12.4v2.2h11.6v-2.2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>; }
function ChevronIcon() { return <svg viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="m3.3 4.7 2.7 2.7 2.7-2.7" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" /></svg>; }
function ClockIcon() { return <svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><circle cx="10" cy="10" r="7" stroke="currentColor" strokeWidth="1.5" /><path d="M10 5.7v4.6l3 1.8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>; }
function InvoiceIcon() { return <svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M5 2.8h7l3 3v11.4H5V2.8Z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" /><path d="M12 2.8v3.5h3M7.5 10h5M7.5 13h5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>; }
function VaultIcon() { return <svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><rect x="2.8" y="4.5" width="14.4" height="11.8" rx="2" stroke="currentColor" strokeWidth="1.5" /><circle cx="10" cy="10.4" r="3" stroke="currentColor" strokeWidth="1.5" /><path d="M10 8.9v3M5.2 4.5V3m9.6 1.5V3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>; }
function ShieldIcon() { return <svg viewBox="0 0 18 18" fill="none" aria-hidden="true"><path d="M9 2.4 14.8 4.5v4.2c0 3.4-2.4 5.7-5.8 7-3.4-1.3-5.8-3.6-5.8-7V4.5L9 2.4Z" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" /><path d="m6.6 8.8 1.6 1.6 3.2-3.2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" /></svg>; }
function WarningIcon() { return <svg viewBox="0 0 18 18" fill="none" aria-hidden="true"><path d="m9 2.5 7 12.1H2L9 2.5Z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" /><path d="M9 6.7v3.6m0 2.1v.1" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>; }

export default App;
