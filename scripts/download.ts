// Downloads the real Lincoln council packet that every bid variant is built from.
// The hash check matters: labels point at packet page numbers, so a different file would silently break them.
import { createHash } from "node:crypto";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";

const URL = "https://lincoln.granicus.com/services/legistar/download/pdf/262422/4B_Final.pdf";
const DEST = "data/raw/lincoln/lincoln_4B.pdf";
const SHA256 = "b620b05292a4047de18541fea8ae3b3588518c5e204a6676522ff7469039eabb";

const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

const existing = await readFile(DEST).catch(() => null);
if (existing && sha(existing) === SHA256) {
  console.log(`${DEST} already present and verified.`);
  process.exit(0);
}

console.log(`Downloading the council packet (about 14 MB) from\n  ${URL}`);
const res = await fetch(URL);
if (!res.ok) throw new Error(`Download failed: HTTP ${res.status}. Download it by hand from the URL above and save it as ${DEST}.`);
const bytes = new Uint8Array(await res.arrayBuffer());

const got = sha(bytes);
if (got !== SHA256) {
  throw new Error(`Downloaded file has a different SHA-256 (${got}). The source may have changed; labels would no longer match its pages.`);
}

await mkdir(dirname(DEST), { recursive: true });
await writeFile(DEST, bytes);
console.log(`Saved ${DEST} (${(bytes.length / 1e6).toFixed(1)} MB), hash verified.`);
