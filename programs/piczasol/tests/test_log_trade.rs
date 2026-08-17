//! LiteSVM smoke + validation tests for `log_trade`.
//!
//! Requires `target/deploy/piczasol-litesvm.so` from `yarn program:build`.
//! That artifact is **SBPF v0** — LiteSVM 0.10 cannot load the v3 deploy binary
//! (`piczasol.so`) used by Agave 4.x localnet.

use {
    anchor_lang::{
        solana_program::instruction::Instruction, InstructionData, ToAccountMetas,
    },
    litesvm::LiteSVM,
    solana_keypair::Keypair,
    solana_message::{Message, VersionedMessage},
    solana_signer::Signer,
    solana_transaction::versioned::VersionedTransaction,
};

fn setup() -> (LiteSVM, Keypair) {
    let program_id = piczasol::id();
    let payer = Keypair::new();
    let mut svm = LiteSVM::new();
    // SBPF v0 twin of the on-chain program (see scripts/build-program.sh).
    let bytes = include_bytes!("../../../target/deploy/piczasol-litesvm.so");
    svm.add_program(program_id, bytes)
        .expect("load piczasol-litesvm.so — run: yarn program:build");
    svm.airdrop(&payer.pubkey(), 1_000_000_000).unwrap();
    (svm, payer)
}

fn log_trade_ix(payer: &Keypair, action: String, amount: u64) -> Instruction {
    Instruction {
        program_id: piczasol::id(),
        accounts: piczasol::accounts::LogTrade {
            signer: payer.pubkey(),
        }
        .to_account_metas(None),
        data: piczasol::instruction::LogTrade { action, amount }.data(),
    }
}

fn send(
    svm: &mut LiteSVM,
    payer: &Keypair,
    instruction: Instruction,
) -> Result<litesvm::types::TransactionMetadata, litesvm::types::FailedTransactionMetadata> {
    let blockhash = svm.latest_blockhash();
    let msg = Message::new_with_blockhash(&[instruction], Some(&payer.pubkey()), &blockhash);
    let tx = VersionedTransaction::try_new(VersionedMessage::Legacy(msg), &[payer]).unwrap();
    svm.send_transaction(tx)
}

#[test]
fn log_trade_succeeds() {
    let (mut svm, payer) = setup();
    let ix = log_trade_ix(&payer, "buy".to_string(), 1_000_000);
    let meta = send(&mut svm, &payer, ix).expect("log_trade should succeed");
    // Program logs include our msg! line
    let joined = meta.logs.join("\n");
    assert!(
        joined.contains("TradeEvent") || joined.contains("buy") || joined.contains("Instruction: LogTrade"),
        "expected program logs, got:\n{joined}"
    );
}

#[test]
fn log_trade_rejects_empty_action() {
    let (mut svm, payer) = setup();
    let ix = log_trade_ix(&payer, String::new(), 1);
    let err = send(&mut svm, &payer, ix).expect_err("empty action must fail");
    let logs = err.meta.logs.join("\n");
    assert!(
        logs.contains("ActionEmpty") || logs.contains("non-empty"),
        "expected ActionEmpty, logs:\n{logs}"
    );
}

#[test]
fn log_trade_rejects_action_too_long() {
    let (mut svm, payer) = setup();
    let long = "x".repeat(piczasol::MAX_ACTION_LEN + 1);
    let ix = log_trade_ix(&payer, long, 1);
    let err = send(&mut svm, &payer, ix).expect_err("oversized action must fail");
    let logs = err.meta.logs.join("\n");
    assert!(
        logs.contains("ActionTooLong") || logs.contains("MAX_ACTION_LEN"),
        "expected ActionTooLong, logs:\n{logs}"
    );
}

#[test]
fn log_trade_accepts_max_len_action() {
    let (mut svm, payer) = setup();
    let maxed = "a".repeat(piczasol::MAX_ACTION_LEN);
    let ix = log_trade_ix(&payer, maxed, 0);
    assert!(
        send(&mut svm, &payer, ix).is_ok(),
        "exactly MAX_ACTION_LEN should pass"
    );
}

#[test]
fn log_trade_zero_amount_allowed() {
    let (mut svm, payer) = setup();
    let ix = log_trade_ix(&payer, "MOCK".to_string(), 0);
    assert!(send(&mut svm, &payer, ix).is_ok());
}
