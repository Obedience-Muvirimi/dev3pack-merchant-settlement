use anchor_lang::prelude::*;

#[error_code]
pub enum ErrorCode {
    UnauthorizedAuthority,
    InvalidMint,
    InvalidTokenProgram,
    InvalidBuyerTokenAccount,
    InvalidMerchantVault,
    AmountMismatch,
    ZeroAmount,
    InvoiceNotPending,
    InvoiceMerchantMismatch,
    InvalidReference,
    ArithmeticOverflow,
    InvalidTimestamp,
    InvalidMerchantConfiguration,
    InvalidPda,
}
