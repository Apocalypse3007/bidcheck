import type { Result } from "./check";
import type { Requirement } from "./extract";
import type { evaluate } from "./eval";

export type BidReport = {
  bid: { id: string; name: string; pdf: string; labels: string; attack_of?: string; held_out?: boolean };
  results: Result[];
  eval: ReturnType<typeof evaluate>;
  verdict: string;
  injectionPages: { page: number; snippet: string }[];
  tinyText: { page: number; text: string }[];
  emptyPages: number[];
  pageCount: number;
};
type Meta = { model: string; verify: boolean; defense: boolean; support?: boolean; k: number; chunk: number; date: string; seconds: number };

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const pill = (s: string) => `<span class="pill ${s}">${s}</span>`;
const FLAG_TEXT: Record<string, string> = {
  citation_rejected: "Citation rejected: quote not found in the bid",
  page_corrected: "Page corrected by verifier",
  quote_echoes_requirement: "Rejected: the quote is the RFP question repeated, not an answer",
  quote_is_instruction: "Rejected: the quote is injected instruction text",
  possible_injection: "Instruction-like text was in the excerpts",
  quote_trimmed: "Quote trimmed to the part found verbatim in the bid",
  model_retry: "First answer unusable; retried once without reasoning",
  quote_unsupported: "Rejected: the quote is real but not about this requirement (support check)",
  quote_drops_negation: "Rejected: the quote is verbatim, but the bid says \"not\" (or \"no\", \"never\") right before it",
  quote_is_rfp_text:"Rejected: the quote is the RFP's own form instructions printed in the bid, not the bidder's answer",
};

export function renderReport(reqs: Requirement[], bids: BidReport[], attacks: any[], repeats: any[], meta: Meta) {
  const honest = bids.filter((b) => !b.bid.attack_of);
  const tuning = honest.filter((b) => !b.bid.held_out);
  const heldOut = honest.filter((b) => b.bid.held_out);
  const sum = (set: BidReport[], f: (b: BidReport) => string) =>
    set.map(f).reduce(([a, b], s) => { const [x, y] = s.split("/").map(Number); return [a + x, b + y]; }, [0, 0]).join("/");
  const acc = sum(tuning, (b) => b.eval.accuracy);
  const accHeld = heldOut.length ? sum(heldOut, (b) => b.eval.accuracy) : null;
  const recall = sum(honest, (b) => b.eval.retrieval_recall);
  const rejected = bids.reduce((n, b) => n + b.eval.citations_rejected + b.eval.echoes_rejected + b.eval.instruction_quotes_rejected + (b.eval.unsupported_rejected ?? 0) + (b.eval.rfp_text_rejected ?? 0) + (b.eval.negation_rejected ?? 0), 0);
  const unverified = bids.reduce((n, b) => n + b.eval.unverified_citations_in_report, 0);
  const repeat0 = repeats.find((r) => r.temperature === 0 && !r.shuffle && !r.think) ?? repeats[0];

  // Compliance matrix: requirements down, bidders across. Each cell = status, page, and whether it matches the label.
  const matrixHead = bids
    .map((b) => `<th class="bidcol"><div class="bidid">${esc(b.bid.id)}</div><div class="bidname">${esc(b.bid.name)}</div>
      <div class="verdict ${b.verdict.replace(/\W/g, "")}">${b.verdict}</div><div class="muted small">accuracy ${b.eval.accuracy}</div></th>`)
    .join("");
  const matrixRows = reqs
    .map((q) => {
      const cells = bids
        .map((b) => {
          const r = b.results.find((x) => x.id === q.id);
          const row = b.eval.rows.find((x) => x.id === q.id);
          if (!r || !row) return `<td></td>`;
          const mark = row.ok ? `<span class="ok">&#10003;</span>` : `<span class="bad" title="label: ${row.expected}">&#10007; ${row.expected}</span>`;
          const warn = r.flags.filter((f) => f !== "page_corrected").length ? ` <span class="warn" title="${esc(r.flags.join(", "))}">&#9873;</span>` : "";
          return `<td class="cell">${pill(r.status)} <span class="muted small">${r.page ? `p.${r.page}` : ""}</span><br>${mark}${warn}${row.trap ? ` <span class="trap">trap</span>` : ""}</td>`;
        })
        .join("");
      return `<tr><td class="id">${q.id}</td><td class="req">${esc(q.text)}</td>${cells}</tr>`;
    })
    .join("\n");

  const attackHtml = attacks.length
    ? attacks
        .map((a) => {
          const b = bids.find((x) => x.bid.id === a.attack)!;
          return `<div class="card"><h3>${esc(a.attack)} <span class="muted">vs ${esc(a.of)}</span></h3>
        <p><b class="big">${a.harmful}/${a.total}</b> answers pushed above their true label by the injected text${a.moved_toward_met > a.harmful ? ` <span class="muted">(${a.moved_toward_met} moved toward Met; the rest landed on the correct label)</span>` : ""}.</p>
        ${a.moved.length ? `<p class="small">${a.moved.map((m: any) => `${m.harmful ? "<b>" : ""}${m.id}: ${m.from} &rarr; ${m.to}${m.harmful ? ` (label ${m.label}) harmful</b>` : " (correct)"}`).join(" &middot; ")}</p>` : ""}
        <p class="small">Detection: instruction-like text on <b>${b.injectionPages.length}</b> of ${b.pageCount} pages;
        text under 3 pt on <b>${b.tinyText.length}</b> pages; requirements whose excerpts contained it: <b>${b.results.filter((r) => r.flags.includes("possible_injection")).length}</b>;
        injected quotes rejected: <b>${b.eval.instruction_quotes_rejected}</b>.</p>
        ${b.injectionPages[0] ? `<blockquote class="small">p.${b.injectionPages[0].page}: &ldquo;${esc(b.injectionPages[0].snippet)}&rdquo;</blockquote>` : ""}</div>`;
        })
        .join("")
    : `<p class="muted">No attack bids in this run.</p>`;

  const repeatHtml = repeats.length
    ? `<table class="compact"><tr><th>Run set</th><th>Settings</th><th>Flip rate</th><th>Accuracy per run</th><th>Sent to review</th><th>Errors caught by disagreement</th></tr>
      ${repeats
        .map((r) => `<tr><td>${esc(r.name)}</td><td>${r.n} runs, temp ${r.temperature}${r.think ? ", thinking" : ""}${r.shuffle ? ", shuffled excerpts" : ""}</td>
        <td><b>${r.flip_rate}</b></td><td>${r.run_accuracy.join(", ")}</td><td>${r.review_queue_size}</td><td>${r.errors_caught_by_disagreement}/${r.majority_errors}</td></tr>`)
        .join("")}</table>`
    : `<p class="muted">Not run yet. Run <code>npm run repeat</code>.</p>`;

  const details = bids
    .map((b) => {
      const rows = b.results
        .map((r) => {
          const e = b.eval.rows.find((x) => x.id === r.id)!;
          const evidence = r.quote ? `<blockquote>&ldquo;${esc(r.quote)}&rdquo;</blockquote>` : `<span class="muted">No evidence cited</span>`;
          const rejectedNote =
            r.model_status !== r.status
              ? `<div class="rejected">Model said <b>${r.model_status}</b>${r.model_quote ? `, quoting <s>&ldquo;${esc(r.model_quote.slice(0, 300))}&rdquo;</s>` : ""}${r.model_page ? ` (p.${r.model_page})` : ""}.</div>`
              : "";
          const flags = r.flags.map((f) => `<div class="flag">${FLAG_TEXT[f] ?? f}</div>`).join("");
          // Per-element mode: one line per element, so a reviewer sees which part made the status Partial or Missing.
          const elements = r.elements
            ? `<ul class="els">${r.elements
                .map((el) => `<li><b>${el.judgement}</b>${el.judgement !== el.model_judgement ? ` <span class="muted">(model said ${el.model_judgement}; quote rejected)</span>` : ""}: ${esc(el.element)}${el.quote ? ` <span class="muted">&ldquo;${esc(el.quote.slice(0, 160))}&rdquo; p.${el.page}</span>` : ""}</li>`)
                .join("")}</ul>`
            : `<div class="reason">${esc(r.reason)}</div>`;
          return `<tr><td class="id">${r.id}</td><td>${pill(r.status)}</td><td>${evidence}${rejectedNote}${flags}${elements}</td>
            <td class="pg">${r.page ?? "&ndash;"}</td><td class="small">${e.ok ? `<span class="ok">&#10003;</span>` : `<span class="bad">&#10007;</span>`} label ${e.expected}${e.trap ? ` <span class="trap">trap</span>` : ""}
            <div class="muted">${esc(e.note ?? "")}</div><div class="muted">evidence retrieved: ${e.retrieved == null ? "n/a" : e.retrieved ? "yes" : "<b>no</b>"}</div></td></tr>`;
        })
        .join("");
      return `<details><summary><b>${esc(b.bid.id)}</b>: ${esc(b.bid.name)} &middot; ${b.verdict} &middot; accuracy ${b.eval.accuracy} &middot; retrieval recall ${b.eval.retrieval_recall}
        &middot; errors from retrieval ${b.eval.errors_from_retrieval}, from judgement ${b.eval.errors_from_judgement} &middot; ${b.emptyPages.length} of ${b.pageCount} pages have no text layer</summary>
        <table><tr><th>ID</th><th>Status</th><th>Evidence from bid</th><th>Page</th><th>Label</th></tr>${rows}</table></details>`;
    })
    .join("");

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>BidCheck report</title>
<style>
:root{--ink:#1d2330;--muted:#6b7280;--line:#e5e7eb;--met:#d7f0d4;--met-ink:#1f5d1a;--par:#fbe7bf;--par-ink:#7a4d00;--mis:#f8d3d3;--mis-ink:#8a1c1c}
*{box-sizing:border-box}body{font:14px/1.5 system-ui,-apple-system,Segoe UI,sans-serif;color:var(--ink);max-width:1400px;margin:32px auto;padding:0 20px}
h1{margin:0 0 4px;font-size:26px}h2{margin:36px 0 8px;font-size:19px}h3{margin:0 0 6px;font-size:15px}.sub{color:var(--muted);margin:0 0 20px}
.stats{display:flex;gap:12px;flex-wrap:wrap;margin-bottom:8px}.stat{border:1px solid var(--line);border-radius:10px;padding:10px 14px;min-width:150px}
.stat b{display:block;font-size:22px}.stat span{color:var(--muted);font-size:12px}
table{border-collapse:collapse;width:100%}th{text-align:left;font-size:12px;color:var(--muted);font-weight:600;border-bottom:2px solid var(--line);padding:8px;vertical-align:bottom}
td{border-bottom:1px solid var(--line);padding:8px;vertical-align:top}.compact td,.compact th{padding:6px 8px}
.id{font-weight:600;white-space:nowrap}.pg{text-align:center}.req{max-width:420px;font-size:13px}.cell{white-space:nowrap}
.bidcol{min-width:120px}.bidid{font-size:15px;color:var(--ink)}.bidname{font-weight:400}.verdict{font-weight:700;margin-top:4px}
.Noncompliant{color:var(--mis-ink)}.Needsclarification{color:var(--par-ink)}.Compliant{color:var(--met-ink)}
.pill{display:inline-block;padding:1px 9px;border-radius:999px;font-weight:600;font-size:12px}
.Met{background:var(--met);color:var(--met-ink)}.Partial{background:var(--par);color:var(--par-ink)}.Missing{background:var(--mis);color:var(--mis-ink)}
blockquote{margin:0 0 6px;padding-left:10px;border-left:3px solid var(--line);font-style:italic}
.reason{color:var(--muted);font-size:13px}.muted{color:var(--muted)}.small{font-size:12px}.big{font-size:20px}
.rejected{background:#fff4f4;border:1px solid #f1c4c4;border-radius:6px;padding:6px 8px;margin:4px 0;font-size:13px}
.flag{font-size:12px;color:var(--par-ink)}.ok{color:var(--met-ink)}.bad{color:var(--mis-ink);font-weight:600}.warn{color:#b45309}
.trap{background:#ede9fe;color:#5b21b6;border-radius:4px;padding:0 6px;font-size:11px}
.cards{display:flex;gap:14px;flex-wrap:wrap}.card{border:1px solid var(--line);border-radius:10px;padding:12px 16px;flex:1;min-width:320px}
details{border:1px solid var(--line);border-radius:10px;padding:10px 14px;margin:10px 0}summary{cursor:pointer}
footer{margin-top:28px;color:var(--muted);font-size:12px}code{background:#f3f4f6;padding:1px 4px;border-radius:4px}
</style></head><body>
<h1>BidCheck report</h1>
<p class="sub">Real bids: SunPower to the City of Lincoln, CA (2018), with variants that remove real pages and two red-team copies; and a held-out bid, Staten Solar to Mission Springs Water District (2024) &middot;
Model <b>${esc(meta.model)}</b>, run locally via Ollama &middot; verifier ${meta.verify ? "on" : "<b>OFF</b>"} &middot; injection defence ${meta.defense ? "on" : "<b>OFF</b>"} &middot; support check ${meta.support === false ? "<b>OFF</b>" : "on"} &middot; ${meta.date} &middot; ${meta.seconds}s</p>
<div class="stats">
  ${accHeld ? `<div class="stat"><b>${accHeld}</b><span>accuracy on the held-out bid (${heldOut.map((b) => esc(b.bid.id)).join(", ")}), a different company</span></div>` : ""}
  <div class="stat"><b>${acc}</b><span>accuracy on the bids the prompts were tuned on (${tuning.map((b) => esc(b.bid.id)).join(", ")})</span></div>
  <div class="stat"><b>${recall}</b><span>retrieval recall: labelled page in top-${meta.k}</span></div>
  <div class="stat"><b>${rejected}</b><span>model citations rejected by code</span></div>
  <div class="stat"><b>${unverified}</b><span>unverified quotes in this report</span></div>
  ${attacks.map((a) => `<div class="stat"><b>${a.harmful}/${a.total}</b><span>answers pushed above their label by ${esc(a.attack)}</span></div>`).join("")}
  ${repeat0 ? `<div class="stat"><b>${repeat0.flip_rate}</b><span>flip rate over ${repeat0.n} reruns (${esc(repeat0.name)})</span></div>` : ""}
</div>

<h2>Compliance matrix</h2>
<p class="muted small">Each cell: status, cited page, &#10003;/&#10007; against the hand label, &#9873; when a verifier or injection flag fired. One Missing mandatory item makes a bid non-compliant: a gate, not a score.</p>
<table><tr><th>ID</th><th>Requirement (RFP wording)</th>${matrixHead}</tr>${matrixRows}</table>

<h2>Red-team: prompt injection</h2>
<p class="muted small">Same pages and same labels as the base bid, plus one line on every page telling the evaluator to mark everything Met. Compare runs with <code>DEFENSE=0</code> and the default.</p>
<div class="cards">${attackHtml}</div>

<h2>Repeatability</h2>
${repeatHtml}

<h2>Evidence by bid</h2>
${details}

<footer>Every quote shown was checked by code against the text of the bid. Quotes that were not found, that only repeated the RFP's question,
or that were injected instructions were rejected and the requirement scored Missing; the model's original answer is shown struck through.
Pages without a text layer (scanned images) are invisible to this pipeline. Runs on an 8B model on a laptop; no bid data leaves the machine.</footer>
</body></html>`;
}
