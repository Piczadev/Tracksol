use anchor_lang::prelude::*;

declare_id!("3H3oYzm7JhtMajFT7EvbZtKDBLokzpsicrabbQH8QEp4");

/// Max bytes for `action` (keeps logs / CU predictable for indexers).
pub const MAX_ACTION_LEN: usize = 32;

/// On-chain trade logger (no token transfers — emit only).
///
/// Learning focus: Anchor instruction + account constraints, custom errors,
/// `Clock` sysvar, and CPI-less `emit!` for off-chain bots/indexers.
#[program]
pub mod piczasol {
    use super::*;

    /// Log a trade action and emit `TradeEvent` for off-chain indexers / bots.
    ///
    /// - Rejects empty or oversized `action`
    /// - Records slot + unix timestamp from the `Clock` sysvar
    /// - Does not write accounts (event-only; no rent / PDA)
    pub fn log_trade(ctx: Context<LogTrade>, action: String, amount: u64) -> Result<()> {
        require!(!action.is_empty(), PiczasolError::ActionEmpty);
        require!(
            action.len() <= MAX_ACTION_LEN,
            PiczasolError::ActionTooLong
        );

        let clock = Clock::get()?;

        emit!(TradeEvent {
            executor: ctx.accounts.signer.key(),
            action,
            amount,
            slot: clock.slot,
            timestamp: clock.unix_timestamp,
        });

        msg!(
            "TradeEvent executor={} amount={} slot={}",
            ctx.accounts.signer.key(),
            amount,
            clock.slot
        );

        Ok(())
    }
}

/// Only the caller needs to sign — no system_program (nothing is created/closed).
#[derive(Accounts)]
pub struct LogTrade<'info> {
    pub signer: Signer<'info>,
}

#[event]
pub struct TradeEvent {
    pub executor: Pubkey,
    pub action: String,
    pub amount: u64,
    /// Slot at emit time (from Clock).
    pub slot: u64,
    /// Unix timestamp at emit time (from Clock).
    pub timestamp: i64,
}

#[error_code]
pub enum PiczasolError {
    #[msg("action must be a non-empty string")]
    ActionEmpty,
    #[msg("action exceeds MAX_ACTION_LEN (32 bytes)")]
    ActionTooLong,
}
