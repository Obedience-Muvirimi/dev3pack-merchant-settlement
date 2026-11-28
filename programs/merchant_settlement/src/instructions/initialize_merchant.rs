use anchor_lang::prelude::*;
use anchor_spl::{
    associated_token::AssociatedToken,
    token::{Mint, Token, TokenAccount},
};

use crate::state::MerchantConfig;

#[derive(Accounts)]
pub struct InitializeMerchant<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    #[account(
        init,
        payer = authority,
        space = MerchantConfig::SPACE,
        seeds = [b"merchant", authority.key().as_ref()],
        bump
    )]
    pub merchant_config: Account<'info, MerchantConfig>,
    pub settlement_mint: Account<'info, Mint>,
    #[account(
        init,
        payer = authority,
        associated_token::mint = settlement_mint,
        associated_token::authority = merchant_config,
        associated_token::token_program = token_program
    )]
    pub vault: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

pub fn handler(ctx: Context<InitializeMerchant>) -> Result<()> {
    let config = &mut ctx.accounts.merchant_config;
    config.authority = ctx.accounts.authority.key();
    config.settlement_mint = ctx.accounts.settlement_mint.key();
    config.vault = ctx.accounts.vault.key();
    config.bump = ctx.bumps.merchant_config;
    config.version = MerchantConfig::VERSION;
    Ok(())
}
