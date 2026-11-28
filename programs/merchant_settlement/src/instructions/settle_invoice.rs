use anchor_lang::prelude::*;
use anchor_spl::token::{self, Mint, Token, TokenAccount, TransferChecked};

use crate::{
    errors::ErrorCode,
    events::InvoicePaid,
    state::{Invoice, InvoiceStatus, MerchantConfig},
};

#[derive(Accounts)]
pub struct SettleInvoice<'info> {
    pub buyer: Signer<'info>,
    #[account(
        seeds = [b"merchant", merchant_config.authority.as_ref()],
        bump = merchant_config.bump,
        constraint = merchant_config.version == MerchantConfig::VERSION
            @ ErrorCode::InvalidMerchantConfiguration
    )]
    pub merchant_config: Account<'info, MerchantConfig>,
    #[account(
        mut,
        seeds = [
            b"invoice",
            merchant_config.key().as_ref(),
            &invoice.invoice_id.to_le_bytes()
        ],
        bump = invoice.bump,
        constraint = invoice.merchant == merchant_config.key()
            @ ErrorCode::InvoiceMerchantMismatch
    )]
    pub invoice: Account<'info, Invoice>,
    #[account(address = merchant_config.settlement_mint @ ErrorCode::InvalidMint)]
    pub mint: Account<'info, Mint>,
    #[account(
        mut,
        constraint = buyer_token_account.owner == buyer.key()
            @ ErrorCode::InvalidBuyerTokenAccount,
        constraint = buyer_token_account.mint == mint.key()
            @ ErrorCode::InvalidBuyerTokenAccount
    )]
    pub buyer_token_account: Account<'info, TokenAccount>,
    #[account(
        mut,
        address = merchant_config.vault @ ErrorCode::InvalidMerchantVault,
        associated_token::mint = mint,
        associated_token::authority = merchant_config,
        associated_token::token_program = token_program
    )]
    pub merchant_vault: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}

pub fn handler(ctx: Context<SettleInvoice>, amount: u64) -> Result<()> {
    require!(
        ctx.accounts.invoice.status == InvoiceStatus::Pending,
        ErrorCode::InvoiceNotPending
    );
    require!(amount > 0, ErrorCode::ZeroAmount);
    require!(
        amount == ctx.accounts.invoice.amount,
        ErrorCode::AmountMismatch
    );

    let paid_at = Clock::get()?.unix_timestamp;
    let merchant = ctx.accounts.merchant_config.key();
    let invoice_key = ctx.accounts.invoice.key();
    let invoice_id = ctx.accounts.invoice.invoice_id;
    let payer = ctx.accounts.buyer.key();

    token::transfer_checked(
        CpiContext::new(
            ctx.accounts.token_program.to_account_info(),
            TransferChecked {
                from: ctx.accounts.buyer_token_account.to_account_info(),
                mint: ctx.accounts.mint.to_account_info(),
                to: ctx.accounts.merchant_vault.to_account_info(),
                authority: ctx.accounts.buyer.to_account_info(),
            },
        ),
        amount,
        ctx.accounts.mint.decimals,
    )?;

    let invoice = &mut ctx.accounts.invoice;
    invoice.status = InvoiceStatus::Paid;
    invoice.payer = payer;
    invoice.paid_at = paid_at;
    invoice.cancelled_at = 0;

    emit!(InvoicePaid {
        merchant,
        invoice: invoice_key,
        invoice_id,
        payer,
        amount,
        paid_at,
    });
    Ok(())
}
