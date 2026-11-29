import React, { useMemo, useState } from "react";
import ReactDOM from "react-dom/client";
import { ConnectionProvider, WalletProvider } from "@solana/wallet-adapter-react";
import { WalletModalProvider } from "@solana/wallet-adapter-react-ui";
import { PhantomWalletAdapter } from "@solana/wallet-adapter-phantom";
import App from "./App";
import { DEVNET_ENDPOINT } from "./chain";
import "./styles.css";
import "@solana/wallet-adapter-react-ui/styles.css";

function Root() {
  const wallets = useMemo(() => [new PhantomWalletAdapter()], []);
  const [walletError, setWalletError] = useState("");

  return (
    <ConnectionProvider endpoint={DEVNET_ENDPOINT}>
      <WalletProvider
        wallets={wallets}
        autoConnect
        onError={(error) => {
          console.error("Wallet connection failed.", error);
          setWalletError(error.message);
        }}
      >
        <WalletModalProvider>
          {walletError && (
            <div className="notice notice-error wallet-connection-notice" role="alert">
              <span>Wallet connection failed: {walletError}</span>
              <button
                aria-label="Dismiss wallet error"
                onClick={() => setWalletError("")}
              >
                ×
              </button>
            </div>
          )}
          <App />
        </WalletModalProvider>
      </WalletProvider>
    </ConnectionProvider>
  );
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <Root />
  </React.StrictMode>,
);
