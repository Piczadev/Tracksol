/**
 * Mini client for localnet.
 *
 * Prerequisites:
 *   solana-test-validator   # terminal 1
 *   solana config set --url localhost
 *   anchor build && anchor deploy
 *
 * Run:
 *   yarn ts-node app/play.ts
 */
import * as anchor from "@anchor-lang/core";
import { Program } from "@anchor-lang/core";
import type { Piczasol } from "../target/types/piczasol";

async function main() {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);

  const program = anchor.workspace.piczasol as Program<Piczasol>;
  const author = provider.wallet.publicKey;

  const [notePda] = anchor.web3.PublicKey.findProgramAddressSync(
    [Buffer.from("note"), author.toBuffer()],
    program.programId
  );

  console.log("Program:", program.programId.toBase58());
  console.log("Author: ", author.toBase58());
  console.log("Note PDA:", notePda.toBase58());

  // Create
  const createSig = await program.methods
    .createNote("Mi primera nota en Solana 🚀")
    .accounts({
      author,
      note: notePda,
    })
    .rpc();
  console.log("create_note tx:", createSig);

  let note = await program.account.note.fetch(notePda);
  console.log("Contenido:", note.content);

  // Update
  const updateSig = await program.methods
    .updateNote("Actualizada con amor por piczadev")
    .accounts({
      author,
      note: notePda,
    })
    .rpc();
  console.log("update_note tx:", updateSig);

  note = await program.account.note.fetch(notePda);
  console.log("Contenido:", note.content);

  // Delete (optional — comment out if you want to keep the note)
  // const deleteSig = await program.methods
  //   .deleteNote()
  //   .accounts({ author, note: notePda })
  //   .rpc();
  // console.log("delete_note tx:", deleteSig);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
