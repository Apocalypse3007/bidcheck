import { readFile, writeFile, mkdir } from "node:fs/promises";
import { parsePdf } from "./parse";
import { chunkPages, embedChunks, warmQueries } from "./retrieve";
import { checkRequirement, type Result } from "./check";
import { evaluate, flipRate, type Label } from "./eval";
import { MODEL } from "./ollama";
import type { Requirement } from "./extract";

// Step 11: run every requirement of one bid N times and measure how often the status changes.
// Env: BID=A, N=5, TEMPERATURE=0, THINK=1, SHUFFLE=1 (shuffle excerpt order each run)
const BID = process.env.BID ?? "A";
const N = Number(process.env.N ?? 5);
// Not TEMP: on Windows that variable already holds the temp-folder path.
const TEMP = Number(process.env.TEMPERATURE ?? 0);
if (Number.isNaN(TEMP)) throw new Error("TEMPERATURE must be a number");
const THINK = process.env.THINK === "1";
const SHUFFLE = process.env.SHUFFLE === "1";

const load = async (p: string) => JSON.parse(await readFile(p, "utf8"));
const bid = (await load("data/bids.json")).find((b: any) => b.id === BID);
if (!bid) throw new Error(`No bid ${BID} in data/bids.json`);
const reqs: Requirement[] = await load("data/requirements.json");
const labels: Label[] = await load(bid.labels);
const parsed = await parsePdf(bid.pdf);
const chunks = await embedChunks(chunkPages(parsed.pages));
await warmQueries(reqs.map((r) => r.text));

const name = `${BID}.t${TEMP}${THINK ? ".think" : ""}${SHUFFLE ? ".shuffle" : ""}`;
console.log(`Repeatability ${name}: ${N} runs x ${reqs.length} requirements, model ${MODEL}`);
const runs: Result[][] = [];
for (let i = 0; i < N; i++) {
  const run: Result[] = [];
  for (const r of reqs) run.push(await checkRequirement(r, chunks, parsed.pages, { temperature: TEMP, think: THINK, shuffle: SHUFFLE, defense: true }));
  runs.push(run);
  console.log(`  run ${i + 1}: ${run.map((r) => r.status[0] + r.status[1]).join(" ")}  accuracy ${evaluate(run, labels, parsed.pages).accuracy}`);
}

const flip = flipRate(runs);
const truth = new Map(labels.map((l) => [l.id, l.status]));
// "Needs review" policy: send any requirement whose runs disagree to a human. How many real errors does it catch?
const majorityErrors = flip.per.filter((p) => p.majority !== truth.get(p.id));
const caught = majorityErrors.filter((p) => !p.stable).length;
const out = {
  name, bid: BID, model: MODEL, n: N, temperature: TEMP, think: THINK, shuffle: SHUFFLE,
  flip_rate: flip.flip_rate, flip_pct: flip.flip_pct,
  run_accuracy: runs.map((run) => evaluate(run, labels, parsed.pages).accuracy),
  majority_errors: majorityErrors.length,
  errors_caught_by_disagreement: caught,
  review_queue_size: flip.per.filter((p) => !p.stable).length,
  per: flip.per.map((p) => ({ ...p, expected: truth.get(p.id) })),
};
await mkdir("out/repeat", { recursive: true });
await writeFile(`out/repeat/${name}.json`, JSON.stringify(out, null, 2));
console.log(`Flip rate ${out.flip_rate}. Disagreement flags ${out.review_queue_size} for review and catches ${caught}/${majorityErrors.length} majority-vote errors.`);
