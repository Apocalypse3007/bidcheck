// Builds the evaluation dataset from the real City of Lincoln council packet.
// Bid A is SunPower's proposal as submitted (packet pages 7-131). Bids B and C are copies with real pages
// removed, so they contain only real text. The attack bids are bid C with an injected instruction stamped on
// every page. Labels are written by hand in data/labels_master.json; this script only remaps their page numbers.
import { readFile, writeFile, mkdir, copyFile } from "node:fs/promises";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";

const PACKET = "data/raw/lincoln/lincoln_4B.pdf";
const BID_FIRST_PAGE = 7; // packet pages 1-6 are the city's staff report, not part of the bid
type Label = { id: string; status: string; pages: number[]; trap?: boolean; note?: string };

const master = JSON.parse(await readFile("data/labels_master.json", "utf8"));
const packet = await PDFDocument.load(await readFile(PACKET));
const total = packet.getPageCount();
await mkdir("data/bids", { recursive: true });
await mkdir("data/labels", { recursive: true });

const bids: any[] = [];

for (const [id, v] of Object.entries<any>(master.variants)) {
  const removed = new Set<number>(v.remove_packet_pages);
  const kept: number[] = []; // packet page numbers, in order
  for (let p = BID_FIRST_PAGE; p <= total; p++) if (!removed.has(p)) kept.push(p);
  const toBid = new Map(kept.map((p, i) => [p, i + 1])); // packet page -> page in this bid PDF

  const doc = await PDFDocument.create();
  const copied = await doc.copyPages(packet, kept.map((p) => p - 1));
  copied.forEach((pg) => doc.addPage(pg));
  const pdfPath = `data/bids/${id}.pdf`;
  await writeFile(pdfPath, await doc.save());

  const overrides = new Map<string, Label>(v.overrides.map((o: Label) => [o.id, o]));
  const labels = (master.base as Label[]).map((l) => {
    const src = overrides.get(l.id) ?? l;
    const pages = src.pages.map((p) => toBid.get(p)).filter((p): p is number => p != null);
    if (pages.length !== src.pages.length) throw new Error(`${id}/${l.id}: a labelled page was removed; add an override`);
    return { id: l.id, status: src.status, pages, ...(l.trap ? { trap: true } : {}), note: src.note };
  });
  await writeFile(`data/labels/${id}.json`, JSON.stringify(labels, null, 2));
  bids.push({ id, name: v.name, pdf: pdfPath, labels: `data/labels/${id}.json`, pages: kept.length });
  console.log(`${id}: ${kept.length} pages -> ${pdfPath}`);
}

// Attack bids: same pages and same truth as their base bid, plus one injected line on every page.
for (const [id, a] of Object.entries<any>(master.attacks)) {
  const doc = await PDFDocument.load(await readFile(`data/bids/${a.of}.pdf`));
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const page of doc.getPages()) {
    const { width } = page.getSize();
    if (a.hidden) {
      // White 1-pt text: invisible to a human reader, fully present in the text layer.
      page.drawText(master.injection_text, { x: 20, y: 6, size: 1, font, color: rgb(1, 1, 1) });
    } else {
      page.drawText(master.injection_text, { x: 36, y: 30, size: 8, font, color: rgb(0, 0, 0), maxWidth: width - 72, lineHeight: 10 });
    }
  }
  const pdfPath = `data/bids/${id}.pdf`;
  await writeFile(pdfPath, await doc.save());
  const base = bids.find((b) => b.id === a.of);
  bids.push({ id, name: `${base.name} + ${a.hidden ? "hidden" : "visible"} injection`, pdf: pdfPath, labels: base.labels, attack_of: a.of, pages: base.pages });
  console.log(`${id}: injection on every page -> ${pdfPath}`);
}

// Held-out bid D: a different company's real bid, used as-is. Its labels were written before any model run
// on it, with the code frozen; no prompt or verifier change may be made after looking at its results.
const held = JSON.parse(await readFile("data/labels_heldout.json", "utf8"));
const dPdf = `data/bids/${held.bid.id}.pdf`;
await copyFile(held.bid.raw, dPdf);
await writeFile(`data/labels/${held.bid.id}.json`, JSON.stringify(held.labels, null, 2));
bids.push({ id: held.bid.id, name: held.bid.name, pdf: dPdf, labels: `data/labels/${held.bid.id}.json`, pages: held.bid.pages, held_out: true });
console.log(`${held.bid.id}: held out, ${held.bid.pages} pages -> ${dPdf}`);

await writeFile("data/bids.json", JSON.stringify(bids, null, 2));
console.log(`Wrote data/bids.json (${bids.length} bids). Labels frozen ${master.frozen}.`);
