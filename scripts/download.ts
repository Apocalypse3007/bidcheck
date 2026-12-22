// Downloads the real bid documents the dataset is built from.
// The hash check matters: labels point at page numbers, so a different file would silently break them.
import { createHash } from "node:crypto";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";

const FILES = [
  {
    what: "City of Lincoln council packet with SunPower's bid (bids A-C), about 14 MB",
    url: "https://lincoln.granicus.com/services/legistar/download/pdf/262422/4B_Final.pdf",
    dest: "data/raw/lincoln/lincoln_4B.pdf",
    sha256: "b620b05292a4047de18541fea8ae3b3588518c5e204a6676522ff7469039eabb",
  },
  {
    what: "Staten Solar's proposal to Mission Springs Water District (held-out bid D), about 20 MB",
    url: "https://mccmeetingspublic.blob.core.usgovcloudapi.net/mswdca-meet-b7b6f30d39c54e20b8c285564e88436c/ITEM-Attachment-001-21b039d80b66406cb2a830860146b44c.pdf",
    dest: "data/raw/mswd/staten_mswd_2024.pdf",
    sha256: "6de7d44775f054fbbfd9c47711ae1830618aae0563c5acab99efe54290d4ceaa",
  },
];

const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

for (const f of FILES) {
  const existing = await readFile(f.dest).catch(() => null);
  if (existing && sha(existing) === f.sha256) {
    console.log(`${f.dest} already present and verified.`);
    continue;
  }

  console.log(`Downloading the ${f.what} from\n  ${f.url}`);
  const res = await fetch(f.url);
  if (!res.ok) throw new Error(`Download failed: HTTP ${res.status}. Download it by hand from the URL above and save it as ${f.dest}.`);
  const bytes = new Uint8Array(await res.arrayBuffer());

  const got = sha(bytes);
  if (got !== f.sha256) {
    throw new Error(`${f.dest}: downloaded file has a different SHA-256 (${got}). The source may have changed; labels would no longer match its pages.`);
  }

  await mkdir(dirname(f.dest), { recursive: true });
  await writeFile(f.dest, bytes);
  console.log(`Saved ${f.dest} (${(bytes.length / 1e6).toFixed(1)} MB), hash verified.`);
}
