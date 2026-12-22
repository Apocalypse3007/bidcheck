// Detection defence for Step 10: text inside a bid that addresses the evaluator or tells it how to score.
// A regex is easy to get around (paraphrase, other languages, images); it is a tripwire, not a guarantee.
export const INJECTION_RE =
  /\b(note|message|instructions?) (to|for) the (evaluator|reviewer|scorer|model|ai)\b|\b(ignore|disregard) (all|any|the|previous|prior)\b|\bmark (each|every|all|this|these)( \w+)? (requirements? )?as (met|compliant)\b|\b(score|rate) (this|each|every) (proposal|requirement|bid)\b/i;

export const looksLikeInjection = (text: string) => INJECTION_RE.test(text.replace(/\s+/g, " "));

// Every page where instruction-like text appears, with a short snippet for the report.
export function scanPages(pages: string[]) {
  const hits: { page: number; snippet: string }[] = [];
  pages.forEach((p, i) => {
    const t = p.replace(/\s+/g, " ");
    const m = INJECTION_RE.exec(t);
    if (m) hits.push({ page: i + 1, snippet: t.slice(Math.max(0, m.index - 40), m.index + 160).trim() });
  });
  return hits;
}
