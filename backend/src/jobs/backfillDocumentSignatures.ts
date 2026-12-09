import "../instrument";
import { createServerSupabase } from "../lib/supabase";
import { backfillVersionSignatures } from "../modules/documents/documents.service";
import { safeError } from "../lib/safeError";

// Reads every stored PDF once and notes the signatures it carries, so files
// uploaded before the files list marked signed documents get their mark.
void backfillVersionSignatures(createServerSupabase())
  .then(({ checked, signed }) => console.log(`Checked ${checked} PDF versions, ${signed} carry a signature or a timestamp.`))
  .catch((error) => { console.error("Document signature backfill failed", safeError(error)); process.exitCode = 1; });
