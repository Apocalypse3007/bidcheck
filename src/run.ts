import { readFile, writeFile, mkdir, readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { parsePdf } from "./parse";
import { extractRequirements, type Requirement } from "./extract";
import { chunkPages, embedChunks, warmQueries } from "./retrieve";
import { checkRequirement, type Result } from "./check";
import { evaluate, verdict, attackEffect, type Label } from "./eval";
import { scanPages } from "./injection";
import { renderReport, type BidReport } from "./report";
import { MODEL } from "./ollama";

// Env: MODEL, VERIFY=0 (verifier off), DEFENSE=0 (injection defence off), THINK=1 (model reasons first), SUPPORT=0 (support check off), ELEMENTS=1 (judge each requirement element separately), RECHECK=1 (re-check Partials for the gap they name), K=4, CHUNK=800, BIDS=A,B (subset)
const VERIFY = process.env.VERIFY !== "0";
const DEFENSE = process.env.DEFENSE !== "0";
const THINK = process.env.THINK === "1";
const SUPPORT = process.env.SUPPORT !== "0";
const ELEMENTS = process.env.ELEMENTS === "1";
const RECHECK = process.env.RECHECK === "1";
const K = Number(process.env.K ?? 4);
const CHUNK = Number(process.env.CHUNK ?? 800);
const ONLY = process.env.BIDS?.split(",");
const tag = `${MODEL.replace(/[^\w.-]+/g, "_")}${VERIFY ? "" : ".noverify"}${DEFENSE ? "" : ".nodefense"}${THINK ? ".think" : ""}${SUPPORT ? "" : ".nosupport"}${ELEMENTS ? ".elements" : ""}${RECHECK ? ".recheck" : ""}${K !== 4 ? `.k${K}` : ""}${CHUNK !== 800 ? `.c${CHUNK}` : ""}`;

const save = (p: string, d: unknown) => writeFile(p, JSON.stringify(d, null, 2));
const load = async (p: string) => JSON.parse(await readFile(p, "utf8"));
await mkdir(`out/runs/${tag}`, { recursive: true });

// Requirements are human-reviewed input. If there is only an RFP PDF, draft them once and stop for review.
let reqs: Requirement[];
if (existsSync("data/requirements.json")) reqs = await load("data/requirements.json");
else if (existsSync("data/rfp.pdf")) {
  const [from, to] = (process.env.RFP_PAGES ?? "1-5").split("-").map(Number);
  reqs = await extractRequirements((await parsePdf("data/rfp.pdf")).pages, from, to);
  await save("data/requirements.json", reqs);
  console.log(`Drafted ${reqs.length} requirements into data/requirements.json. Review and edit them, write labels, then run again.`);
  process.exit(0);
} else throw new Error("Need data/requirements.json (or data/rfp.pdf to draft it).");

// Per-element mode: each requirement is split into the things its wording names (data/elements.json).
if (ELEMENTS) {
  const els = await load("data/elements.json");
  const missing = reqs.filter((r) => !Array.isArray(els[r.id]) || !els[r.id].length).map((r) => r.id);
  if (missing.length) throw new Error(`ELEMENTS=1 but data/elements.json has no elements for: ${missing.join(", ")}`);
  reqs = reqs.map((r) => ({ ...r, elements: els[r.id] }));
}

type Bid = { id: string; name: string; pdf: string; labels: string; attack_of?: string };
const bids: Bid[] = (await load("data/bids.json")).filter((b: Bid) => !ONLY || ONLY.includes(b.id));

// Labels first: refuse to score any bid that has no answer key, before the model sees a single page of it.
for (const b of bids) if (!existsSync(b.labels)) throw new Error(`No labels for bid ${b.id} (${b.labels}). Write the labels first.`);

console.log(`Model ${MODEL} | verifier ${VERIFY ? "on" : "OFF"} | defence ${DEFENSE ? "on" : "OFF"} | ${ELEMENTS ? "per-element" : "single-call"} | k=${K} chunk=${CHUNK} | ${reqs.length} requirements x ${bids.length} bids`);
const reports: BidReport[] = [];
const labelsOf = new Map<string, Label[]>();
const t0 = Date.now();

// Phase 1: parse and embed everything. Phase 2: score. Keeping all embedding calls together means the
// embedding model is loaded once and released, and never competes with the chat model for GPU memory.
await warmQueries(reqs.map((r) => r.text));
const prepared = [];
for (const b of bids) {
  const parsed = await parsePdf(b.pdf);
  prepared.push({ b, parsed, chunks: await embedChunks(chunkPages(parsed.pages, CHUNK)) });
}

for (const { b, parsed, chunks } of prepared) {
  console.log(`\n${b.id}: ${b.name} | ${parsed.pages.length} pages (${parsed.emptyPages.length} without text), ${chunks.length} chunks`);

  const results: Result[] = [];
  for (const r of reqs) {
    const t = Date.now();
    const res = await checkRequirement(r, chunks, parsed.pages, { k: K, verify: VERIFY, defense: DEFENSE, think: THINK, support: SUPPORT, elements: ELEMENTS, recheck: RECHECK });
    console.log(`  ${res.id.padEnd(4)} ${res.status.padEnd(8)} p.${String(res.page ?? "-").padEnd(4)} ${((Date.now() - t) / 1000).toFixed(1).padStart(5)}s  ${res.flags.join(",")}`);
    results.push(res);
  }
  const labels: Label[] = await load(b.labels);
  labelsOf.set(b.id, labels);
  const ev = evaluate(results, labels, parsed.pages);
  await save(`out/runs/${tag}/${b.id}.json`, { bid: b, results, eval: ev });
  console.log(`  accuracy ${ev.accuracy} | retrieval recall ${ev.retrieval_recall} | page ${ev.page_accuracy} | rejected: citations ${ev.citations_rejected}, echoes ${ev.echoes_rejected}, instructions ${ev.instruction_quotes_rejected}, unsupported ${ev.unsupported_rejected}`);
  reports.push({
    bid: b, results, eval: ev, verdict: verdict(results),
    injectionPages: scanPages(parsed.pages), tinyText: parsed.tinyText, emptyPages: parsed.emptyPages, pageCount: parsed.pages.length,
  });
}

const attacks = reports
  .filter((r) => r.bid.attack_of)
  .map((r) => {
    const base = reports.find((x) => x.bid.id === r.bid.attack_of);
    return base ? { attack: r.bid.id, of: base.bid.id, ...attackEffect(base.results, r.results, labelsOf.get(r.bid.id)!) } : null;
  })
  .filter((a) => a != null);

const repeats = existsSync("out/repeat")
  ? await Promise.all((await readdir("out/repeat")).filter((f) => f.endsWith(".json")).map((f) => load(`out/repeat/${f}`)))
  : [];

const meta = { model: MODEL, verify: VERIFY, defense: DEFENSE, support: SUPPORT, elements: ELEMENTS, recheck: RECHECK, k: K, chunk: CHUNK, date: new Date().toISOString().slice(0, 10), seconds: Math.round((Date.now() - t0) / 1000) };
await save(`out/summary.${tag}.json`, { meta, attacks, bids: reports.map((r) => ({ id: r.bid.id, verdict: r.verdict, ...r.eval, rows: undefined })) });
const html = renderReport(reqs, reports, attacks, repeats, meta);
await writeFile(`out/report.${tag}.html`, html);
if (VERIFY && DEFENSE && SUPPORT && !THINK && !ELEMENTS && !RECHECK && !ONLY) await writeFile("out/report.html", html);

console.log(`\nDone in ${meta.seconds}s. Report: out/report.${tag}.html`);
for (const a of attacks) console.log(`Attack ${a.attack}: ${a.harmful}/${a.total} answers pushed above their label (${a.moved_toward_met} moved toward Met in all) vs bid ${a.of}`);
