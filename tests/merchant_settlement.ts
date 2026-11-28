import * as anchor from "@coral-xyz/anchor";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  createMint,
  getAccount,
  getAssociatedTokenAddressSync,
  getOrCreateAssociatedTokenAccount,
  mintTo,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import { Keypair, PublicKey } from "@solana/web3.js";
import { strict as assert } from "assert";

describe("merchant_settlement", () => {
  const provider = anchor.AnchorProvider.env();
  const payer = provider.wallet.payer;
  if (!payer) {
    throw new Error("The Anchor test provider must use a keypair wallet");
  }
  anchor.setProvider(provider);

  const program = anchor.workspace.MerchantSettlement;
  const merchant = provider.wallet.publicKey;
  const buyer = Keypair.generate();
  const foreignOwner = Keypair.generate();
  let mint: PublicKey;
  let wrongMint: PublicKey;
  let merchantConfig: PublicKey;
  let merchantVault: PublicKey;
  let buyerTokenAccount: PublicKey;
  let wrongMintTokenAccount: PublicKey;
  let foreignOwnerTokenAccount: PublicKey;
  let nextInvoiceId = 0;

  const invoiceAddress = (id: number) =>
    PublicKey.findProgramAddressSync(
      [
        Buffer.from("invoice"),
        merchantConfig.toBuffer(),
        new anchor.BN(id).toArrayLike(Buffer, "le", 8),
      ],
      program.programId,
    )[0];

  const createInvoice = async (
    amount: anchor.BN | number,
    reference = "TEST-ORDER",
  ) => {
    const id = nextInvoiceId++;
    const invoice = invoiceAddress(id);
    await program.methods
      .createInvoice(
        new anchor.BN(id),
        typeof amount === "number" ? new anchor.BN(amount) : amount,
        reference,
      )
      .accounts({
        authority: merchant,
        merchantConfig,
        invoice,
        systemProgram: anchor.web3.SystemProgram.programId,
      })
      .rpc();
    return { id, invoice };
  };

  const settle = (
    invoice: PublicKey,
    amount: anchor.BN | number,
    options: {
      signer?: Keypair;
      buyerAccount?: PublicKey;
      settlementMint?: PublicKey;
      vault?: PublicKey;
    } = {},
  ) =>
    program.methods
      .settleInvoice(
        typeof amount === "number" ? new anchor.BN(amount) : amount,
      )
      .accounts({
        buyer: (options.signer ?? buyer).publicKey,
        merchantConfig,
        invoice,
        mint: options.settlementMint ?? mint,
        buyerTokenAccount: options.buyerAccount ?? buyerTokenAccount,
        merchantVault: options.vault ?? merchantVault,
        tokenProgram: TOKEN_PROGRAM_ID,
      })
      .signers(options.signer ? [options.signer] : [buyer])
      .rpc();

  const expectProgramError = async (
    promise: Promise<unknown>,
    code: string,
  ) => {
    await assert.rejects(promise, (error: unknown) => {
      let actualCode: unknown;
      if (typeof error === "object" && error !== null && "error" in error) {
        const details = error.error;
        if (
          typeof details === "object" &&
          details !== null &&
          "errorCode" in details
        ) {
          const errorCode = details.errorCode;
          if (
            typeof errorCode === "object" &&
            errorCode !== null &&
            "code" in errorCode
          ) {
            actualCode = errorCode.code;
          }
        }
      }
      assert.equal(actualCode, code);
      return true;
    });
  };

  before(async () => {
    mint = await createMint(
      provider.connection,
      payer,
      merchant,
      null,
      6,
    );
    wrongMint = await createMint(
      provider.connection,
      payer,
      merchant,
      null,
      6,
    );

    [merchantConfig] = PublicKey.findProgramAddressSync(
      [Buffer.from("merchant"), merchant.toBuffer()],
      program.programId,
    );
    merchantVault = getAssociatedTokenAddressSync(
      mint,
      merchantConfig,
      true,
      TOKEN_PROGRAM_ID,
    );
    buyerTokenAccount = (
      await getOrCreateAssociatedTokenAccount(
        provider.connection,
        payer,
        mint,
        buyer.publicKey,
      )
    ).address;
    wrongMintTokenAccount = (
      await getOrCreateAssociatedTokenAccount(
        provider.connection,
        payer,
        wrongMint,
        buyer.publicKey,
      )
    ).address;
    foreignOwnerTokenAccount = (
      await getOrCreateAssociatedTokenAccount(
        provider.connection,
        payer,
        mint,
        foreignOwner.publicKey,
      )
    ).address;

    await mintTo(
      provider.connection,
      payer,
      mint,
      buyerTokenAccount,
      merchant,
      1_000,
    );
    await program.methods
      .initializeMerchant()
      .accounts({
        authority: merchant,
        merchantConfig,
        settlementMint: mint,
        vault: merchantVault,
        tokenProgram: TOKEN_PROGRAM_ID,
        associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
        systemProgram: anchor.web3.SystemProgram.programId,
      })
      .rpc();
  });

  it("initializes once and derives a merchant-controlled ATA vault", async () => {
    const config = await program.account.merchantConfig.fetch(merchantConfig);
    const vault = await getAccount(provider.connection, merchantVault);
    assert.equal(config.authority.toBase58(), merchant.toBase58());
    assert.equal(config.settlementMint.toBase58(), mint.toBase58());
    assert.equal(config.vault.toBase58(), merchantVault.toBase58());
    assert.equal(config.version, 1);
    assert.equal(vault.owner.toBase58(), merchantConfig.toBase58());
    assert.equal(vault.mint.toBase58(), mint.toBase58());

    await assert.rejects(
      program.methods
        .initializeMerchant()
        .accounts({
          authority: merchant,
          merchantConfig,
          settlementMint: mint,
          vault: merchantVault,
          tokenProgram: TOKEN_PROGRAM_ID,
          associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
          systemProgram: anchor.web3.SystemProgram.programId,
        })
        .rpc(),
    );
  });

  it("settles only the exact amount, records state and prevents replay", async () => {
    const { id, invoice } = await createInvoice(400, "ORDER-EXACT");
    const buyerBefore = (await getAccount(provider.connection, buyerTokenAccount))
      .amount;
    const vaultBefore = (await getAccount(provider.connection, merchantVault))
      .amount;

    await expectProgramError(settle(invoice, 399), "AmountMismatch");
    await expectProgramError(settle(invoice, 401), "AmountMismatch");
    const pending = await program.account.invoice.fetch(invoice);
    assert.deepEqual(pending.status, { pending: {} });
    assert.equal(
      (await getAccount(provider.connection, buyerTokenAccount)).amount,
      buyerBefore,
    );
    assert.equal(
      (await getAccount(provider.connection, merchantVault)).amount,
      vaultBefore,
    );

    await settle(invoice, 400);
    const paid = await program.account.invoice.fetch(invoice);
    assert.deepEqual(paid.status, { paid: {} });
    assert.equal(paid.invoiceId.toString(), String(id));
    assert.equal(paid.reference, "ORDER-EXACT");
    assert.equal(paid.payer.toBase58(), buyer.publicKey.toBase58());
    assert.ok(paid.createdAt.toNumber() > 0);
    assert.ok(paid.paidAt.toNumber() >= paid.createdAt.toNumber());
    assert.equal(paid.cancelledAt.toNumber(), 0);
    assert.equal(
      (await getAccount(provider.connection, buyerTokenAccount)).amount,
      buyerBefore - 400n,
    );
    assert.equal(
      (await getAccount(provider.connection, merchantVault)).amount,
      vaultBefore + 400n,
    );
    await expectProgramError(settle(invoice, 400), "InvoiceNotPending");
    await assert.rejects(
      program.methods
        .cancelInvoice()
        .accounts({ authority: merchant, merchantConfig, invoice })
        .rpc(),
    );
  });

  it("rejects duplicate invoice IDs, zero amounts and invalid references", async () => {
    const { id, invoice } = await createInvoice(1);
    await assert.rejects(
      program.methods
        .createInvoice(
          new anchor.BN(id),
          new anchor.BN(1),
          "DUPLICATE",
        )
        .accounts({
          authority: merchant,
          merchantConfig,
          invoice,
          systemProgram: anchor.web3.SystemProgram.programId,
        })
        .rpc(),
    );

    const invalidCases = [
      { amount: 0, reference: "ZERO" },
      { amount: 1, reference: "" },
      { amount: 1, reference: "x".repeat(65) },
    ];
    for (const testCase of invalidCases) {
      const id = nextInvoiceId++;
      await expectProgramError(
        program.methods
          .createInvoice(
            new anchor.BN(id),
            new anchor.BN(testCase.amount),
            testCase.reference,
          )
          .accounts({
            authority: merchant,
            merchantConfig,
            invoice: invoiceAddress(id),
            systemProgram: anchor.web3.SystemProgram.programId,
          })
          .rpc(),
        testCase.amount === 0 ? "ZeroAmount" : "InvalidReference",
      );
    }

    const { invoice: boundaryInvoice } = await createInvoice(
      new anchor.BN("18446744073709551615"),
      "x".repeat(64),
    );
    const boundary = await program.account.invoice.fetch(boundaryInvoice);
    assert.equal(boundary.amount.toString(), "18446744073709551615");
    assert.equal(boundary.reference.length, 64);
    await assert.rejects(
      settle(boundaryInvoice, new anchor.BN("18446744073709551615")),
    );
    assert.deepEqual(
      (await program.account.invoice.fetch(boundaryInvoice)).status,
      { pending: {} },
    );
  });

  it("rejects invalid mint, buyer authority and merchant vault", async () => {
    const { invoice: wrongMintInvoice } = await createInvoice(10);
    await expectProgramError(
      settle(wrongMintInvoice, 10, {
        settlementMint: wrongMint,
        buyerAccount: wrongMintTokenAccount,
      }),
      "InvalidMint",
    );
    await expectProgramError(
      settle(wrongMintInvoice, 10, { buyerAccount: wrongMintTokenAccount }),
      "InvalidBuyerTokenAccount",
    );

    const { invoice: wrongOwnerInvoice } = await createInvoice(10);
    await expectProgramError(
      settle(wrongOwnerInvoice, 10, {
        buyerAccount: foreignOwnerTokenAccount,
      }),
      "InvalidBuyerTokenAccount",
    );

    const { invoice: wrongVaultInvoice } = await createInvoice(10);
    await expectProgramError(
      settle(wrongVaultInvoice, 10, { vault: buyerTokenAccount }),
      "InvalidMerchantVault",
    );
  });

  it("rejects insufficient balance and leaves invoice pending", async () => {
    const { invoice } = await createInvoice(1_001);
    await assert.rejects(settle(invoice, 1_001));
    const state = await program.account.invoice.fetch(invoice);
    assert.deepEqual(state.status, { pending: {} });
    assert.equal(
      (await getAccount(provider.connection, buyerTokenAccount)).amount,
      600n,
    );
  });

  it("enforces merchant-only cancellation and terminal cancelled state", async () => {
    const { invoice: unauthorizedInvoice } = await createInvoice(10);
    await assert.rejects(
      program.methods
        .cancelInvoice()
        .accounts({
          authority: buyer.publicKey,
          merchantConfig,
          invoice: unauthorizedInvoice,
        })
        .signers([buyer])
        .rpc(),
    );

    const { invoice } = await createInvoice(10);
    await program.methods
      .cancelInvoice()
      .accounts({ authority: merchant, merchantConfig, invoice })
      .rpc();
    const cancelled = await program.account.invoice.fetch(invoice);
    assert.deepEqual(cancelled.status, { cancelled: {} });
    assert.ok(cancelled.cancelledAt.toNumber() > 0);
    await expectProgramError(settle(invoice, 10), "InvoiceNotPending");
    await expectProgramError(
      program.methods
        .cancelInvoice()
        .accounts({ authority: merchant, merchantConfig, invoice })
        .rpc(),
      "InvoiceNotPending",
    );
  });

  it("rejects unauthorized invoice creation", async () => {
    const id = nextInvoiceId++;
    await assert.rejects(
      program.methods
        .createInvoice(new anchor.BN(id), new anchor.BN(10), "NOT-MERCHANT")
        .accounts({
          authority: buyer.publicKey,
          merchantConfig,
          invoice: invoiceAddress(id),
          systemProgram: anchor.web3.SystemProgram.programId,
        })
        .signers([buyer])
        .rpc(),
    );
  });
});
