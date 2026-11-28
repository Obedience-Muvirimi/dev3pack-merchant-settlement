use anchor_lang::prelude::*;

pub const MAX_REFERENCE_LENGTH: usize = 64;

#[account]
pub struct MerchantConfig {
    pub authority: Pubkey,
    pub settlement_mint: Pubkey,
    pub vault: Pubkey,
    pub bump: u8,
    pub version: u8,
}

impl MerchantConfig {
    pub const VERSION: u8 = 1;
    pub const SPACE: usize = 8 + 32 + 32 + 32 + 1 + 1;
}

#[account]
pub struct Invoice {
    pub merchant: Pubkey,
    pub invoice_id: u64,
    pub amount: u64,
    pub reference: String,
    pub status: InvoiceStatus,
    pub payer: Pubkey,
    pub created_at: i64,
    pub paid_at: i64,
    pub cancelled_at: i64,
    pub bump: u8,
}

impl Invoice {
    pub const SPACE: usize = 8 + 32 + 8 + 8 + 4 + MAX_REFERENCE_LENGTH + 1 + 32 + 8 + 8 + 8 + 1;
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq)]
pub enum InvoiceStatus {
    Pending,
    Paid,
    Cancelled,
}
