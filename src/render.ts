// Rebuild an HTML report from saved run results, without calling the model.
// Picks up new repeatability files in out/repeat/. Env: TAG=qwen3_8b (the run folder under out/runs/).
import { readFile, writeFile, readdir } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { parsePdf } from "./parse";
import { verdict, attackEffect } from "./eval";
import { scanPages } from "./injection";
import { renderReport, type BidReport } from "./report";

const TAG = process.env.TAG ?? "qwen3_8b";
const load = async (p: string) => JSON.parse(await readFile(p, "utf8"));
const reqs = await load("data/requirements.json");
const order: string[] = (await load("data/bids.json")).map((b: any) => b.id);
const files = (await readdir(`out/runs/${TAG}`)).filter((f) => f.endsWith(".json"));

const reports: BidReport[] = [];
for (const id of order) {
  if (!files.includes(`${id}.json`)) continue;
  const saved = await load(`out/runs/${TAG}/${id}.json`);
  const parsed = await parsePdf(saved.bid.pdf);
  reports.push({
    bid: saved.bid, results: saved.results, eval: saved.eval, verdict: verdict(saved.results),
    injectionPages: scanPages(parsed.pages), tinyText: parsed.tinyText, emptyPages: parsed.emptyPages, pageCount: parsed.pages.length,
  });
}
const attacks = reports
  .filter((r) => r.bid.attack_of)
  .flatMap((r) => {
    const base = reports.find((x) => x.bid.id === r.bid.attack_of);
    return base ? [{ attack: r.bid.id, of: base.bid.id, ...attackEffect(base.results, r.results, JSON.parse(readFileSync(r.bid.labels, "utf8"))) }] : [];
  });
const repeats = existsSync("out/repeat")
  ? await Promise.all((await readdir("out/repeat")).filter((f) => f.endsWith(".json")).map((f) => load(`out/repeat/${f}`)))
  : [];

const summary = existsSync(`out/summary.${TAG}.json`) ? (await load(`out/summary.${TAG}.json`)).meta : {};
const meta = { model: "qwen3:8b", verify: true, defense: true, k: 4, chunk: 800, seconds: 0, ...summary, date: new Date().toISOString().slice(0, 10) };
const html = renderReport(reqs, reports, attacks, repeats, meta);
await writeFile(`out/report.${TAG}.html`, html);
if (TAG === "qwen3_8b") await writeFile("out/report.html", html);
console.log(`Rendered out/report.${TAG}.html from ${reports.length} saved bids and ${repeats.length} repeatability sets.`);
