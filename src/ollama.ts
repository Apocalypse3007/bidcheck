import type { z } from "zod";

const OLLAMA = process.env.OLLAMA_URL ?? "http://localhost:11434";
export const MODEL = process.env.MODEL ?? "qwen3:8b";
export const EMBED_MODEL = process.env.EMBED_MODEL ?? "nomic-embed-text";

export type ChatOpts = { temperature?: number; think?: boolean; seed?: number };

// One JSON-schema-constrained chat call. `format` makes Ollama sample only tokens that keep the output valid
// against the schema (constrained decoding); zod then re-checks the parsed value so a bad shape fails loudly.
export async function chatJSON<T>(
  system: string,
  user: string,
  schema: object,
  validator: z.ZodType<T>,
  opts: ChatOpts = {},
): Promise<T> {
  const res = await fetch(`${OLLAMA}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: MODEL,
      // Streamed so the response headers arrive at once: a long answer (reasoning on, busy GPU) would otherwise
      // hit fetch's 5-minute header timeout.
      stream: true,
      think: opts.think ?? false, // Qwen3 thinks by default; off gives a direct, faster answer
      format: schema,
      options: {
        temperature: opts.temperature ?? 0,
        num_ctx: 8192,
        num_predict: opts.think ? 6144 : 1024, // cap runaway output
        ...(opts.seed != null ? { seed: opts.seed } : {}),
      },
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
    }),
  });
  if (!res.ok || !res.body) throw new Error(`ollama ${res.status}: ${await res.text()}`);
  // The stream is newline-delimited JSON; the answer is the concatenation of every message.content piece.
  let content = "", buf = "";
  const decoder = new TextDecoder();
  for await (const part of res.body) {
    buf += decoder.decode(part, { stream: true });
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.error) throw new Error(`ollama: ${msg.error}`);
      content += msg.message?.content ?? "";
    }
  }
  if (!content.trim()) throw new Error("empty answer (the output budget may have been spent on reasoning)");
  return validator.parse(JSON.parse(content));
}

// nomic-embed-text was trained with task prefixes; queries and documents must use different ones.
export async function embed(texts: string[], kind: "doc" | "query"): Promise<number[][]> {
  const prefix = kind === "doc" ? "search_document: " : "search_query: ";
  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += 64) {
    const res = await fetch(`${OLLAMA}/api/embed`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      // keep_alive 0: free the embedding model's GPU memory right away, so the chat model fits fully on an 8 GB card.
      // (With both loaded, the chat model ran partly on CPU: ~40 s per requirement instead of ~2 s.)
      body: JSON.stringify({ model: EMBED_MODEL, input: texts.slice(i, i + 64).map((t) => prefix + t), keep_alive: 0 }),
    });
    if (!res.ok) throw new Error(`embed ${res.status}: ${await res.text()}`);
    out.push(...(await res.json()).embeddings);
  }
  return out;
}
