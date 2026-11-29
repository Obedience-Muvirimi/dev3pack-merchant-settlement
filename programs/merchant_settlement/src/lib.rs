// Anchor 0.31 emits deprecated `AccountInfo::realloc` in generated program code.
#![allow(deprecated)]

use anchor_lang::prelude::*;

pub mod errors;
pub mod events;
pub mod instructions;
pub mod state;

pub use events::*;
pub(crate) use instructions::cancel_invoice::__client_accounts_cancel_invoice;
pub(crate) use instructions::create_invoice::__client_accounts_create_invoice;
pub(crate) use instructions::initialize_merchant::__client_accounts_initialize_merchant;
pub(crate) use instructions::settle_invoice::__client_accounts_settle_invoice;
pub use instructions::{CancelInvoice, CreateInvoice, InitializeMerchant, SettleInvoice};
pub use state::*;

declare_id!("8xNxMMmC29qQNfhkNqmvk6ACAaRKYoLbeRKLdZTFLjzu");

#[program]
pub mod merchant_settlement {
    use super::*;

    pub fn initialize_merchant(ctx: Context<InitializeMerchant>) -> Result<()> {
        instructions::initialize_merchant::handler(ctx)
    }

    pub fn create_invoice(
        ctx: Context<CreateInvoice>,
        invoice_id: u64,
        amount: u64,
        reference: String,
    ) -> Result<()> {
        instructions::create_invoice::handler(ctx, invoice_id, amount, reference)
    }

    pub fn settle_invoice(ctx: Context<SettleInvoice>, amount: u64) -> Result<()> {
        instructions::settle_invoice::handler(ctx, amount)
    }

    pub fn cancel_invoice(ctx: Context<CancelInvoice>) -> Result<()> {
        instructions::cancel_invoice::handler(ctx)
    }
}

#[cfg(test)]
mod tests {
    use super::state::{Invoice, MerchantConfig, MAX_REFERENCE_LENGTH};

    #[test]
    fn account_allocations_match_handoff_schema() {
        assert_eq!(MerchantConfig::SPACE, 106);
        assert_eq!(Invoice::SPACE, 182);
    }

    #[test]
    fn invoice_reference_limit_is_measured_in_bytes() {
        assert_eq!("x".repeat(MAX_REFERENCE_LENGTH).len(), MAX_REFERENCE_LENGTH);
        assert!("é".repeat(33).len() > MAX_REFERENCE_LENGTH);
    }
}
