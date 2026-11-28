use anchor_lang::prelude::*;

use crate::{
    errors::ErrorCode,
    events::InvoiceCancelled,
    state::{Invoice, InvoiceStatus, MerchantConfig},
};

#[derive(Accounts)]
pub struct CancelInvoice<'info> {
    pub authority: Signer<'info>,
    #[account(
        seeds = [b"merchant", authority.key().as_ref()],
        bump = merchant_config.bump,
        has_one = authority @ ErrorCode::UnauthorizedAuthority,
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
}

pub fn handler(ctx: Context<CancelInvoice>) -> Result<()> {
    require!(
        ctx.accounts.invoice.status == InvoiceStatus::Pending,
        ErrorCode::InvoiceNotPending
    );

    let cancelled_at = Clock::get()?.unix_timestamp;
    let invoice = &mut ctx.accounts.invoice;
    invoice.status = InvoiceStatus::Cancelled;
    invoice.cancelled_at = cancelled_at;

    emit!(InvoiceCancelled {
        merchant: ctx.accounts.merchant_config.key(),
        invoice: invoice.key(),
        invoice_id: invoice.invoice_id,
        cancelled_at,
    });
    Ok(())
}
