use anchor_lang::prelude::*;

#[event]
pub struct InvoiceCreated {
    pub merchant: Pubkey,
    pub invoice: Pubkey,
    pub invoice_id: u64,
    pub amount: u64,
    pub reference: String,
    pub created_at: i64,
}

#[event]
pub struct InvoicePaid {
    pub merchant: Pubkey,
    pub invoice: Pubkey,
    pub invoice_id: u64,
    pub payer: Pubkey,
    pub amount: u64,
    pub paid_at: i64,
}

#[event]
pub struct InvoiceCancelled {
    pub merchant: Pubkey,
    pub invoice: Pubkey,
    pub invoice_id: u64,
    pub cancelled_at: i64,
}
