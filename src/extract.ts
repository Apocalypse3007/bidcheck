import { z } from "zod";
import { chatJSON } from "./ollama";

export type Requirement = { id: string; text: string; rfp_section?: string; source_page?: number; elements?: string[] };

const schema = {
  type: "object",
  properties: {
    requirements: {
      type: "array",
      items: {
        type: "object",
        properties: { text: { type: "string" }, source_page: { type: "integer" } },
        required: ["text", "source_page"],
      },
    },
  },
  required: ["requirements"],
};
const Out = z.object({ requirements: z.array(z.object({ text: z.string(), source_page: z.number().int() })) });

// Used only when you have an RFP PDF (data/rfp.pdf) and no data/requirements.json yet.
// Send only the eligibility / minimum-requirements pages so they fit in the context window.
// The output is a draft: a human reviews it once per RFP before any bid is scored.
export async function extractRequirements(pages: string[], from: number, to: number): Promise<Requirement[]> {
  const body = pages
    .slice(from - 1, to)
    .map((t, i) => `--- PAGE ${from + i} ---\n${t}`)
    .join("\n")
    .slice(0, 18000);
  const out = await chatJSON(
    "You extract mandatory bidder requirements from an RFP. Return only requirements a bid must satisfy " +
      "(eligibility, minimums, required documents). One requirement per item, short and specific, in the RFP's words. " +
      "source_page is the PAGE number the requirement appears on.",
    body,
    schema,
    Out,
  );
  return out.requirements.map((r, i) => ({ id: `R${i + 1}`, ...r }));
}
