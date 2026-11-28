use anchor_lang::prelude::*;

use crate::{
    errors::ErrorCode,
    events::InvoiceCreated,
    state::{Invoice, InvoiceStatus, MerchantConfig, MAX_REFERENCE_LENGTH},
};

#[derive(Accounts)]
#[instruction(invoice_id: u64, amount: u64, reference: String)]
pub struct CreateInvoice<'info> {
    #[account(mut)]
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
        init,
        payer = authority,
        space = Invoice::SPACE,
        seeds = [
            b"invoice",
            merchant_config.key().as_ref(),
            &invoice_id.to_le_bytes()
        ],
        bump
    )]
    pub invoice: Account<'info, Invoice>,
    pub system_program: Program<'info, System>,
}

pub fn handler(
    ctx: Context<CreateInvoice>,
    invoice_id: u64,
    amount: u64,
    reference: String,
) -> Result<()> {
    require!(amount > 0, ErrorCode::ZeroAmount);
    require!(
        !reference.is_empty() && reference.as_bytes().len() <= MAX_REFERENCE_LENGTH,
        ErrorCode::InvalidReference
    );

    let created_at = Clock::get()?.unix_timestamp;
    let invoice = &mut ctx.accounts.invoice;
    invoice.merchant = ctx.accounts.merchant_config.key();
    invoice.invoice_id = invoice_id;
    invoice.amount = amount;
    invoice.reference = reference.clone();
    invoice.status = InvoiceStatus::Pending;
    invoice.payer = Pubkey::default();
    invoice.created_at = created_at;
    invoice.paid_at = 0;
    invoice.cancelled_at = 0;
    invoice.bump = ctx.bumps.invoice;

    emit!(InvoiceCreated {
        merchant: ctx.accounts.merchant_config.key(),
        invoice: invoice.key(),
        invoice_id,
        amount,
        reference,
        created_at,
    });
    Ok(())
}
