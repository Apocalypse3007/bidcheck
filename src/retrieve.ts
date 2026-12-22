import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { embed, EMBED_MODEL } from "./ollama";

export type Chunk = { page: number; text: string; vec?: number[] };

// Fixed-size character chunks with overlap, each tagged with its page so citations survive retrieval.
export function chunkPages(pages: string[], size = 800, overlap = 150): Chunk[] {
  const chunks: Chunk[] = [];
  pages.forEach((p, i) => {
    const t = p.replace(/\s+/g, " ").trim();
    if (!t) return; // scanned page: nothing to retrieve
    for (let s = 0; s < t.length; s += size - overlap) {
      chunks.push({ page: i + 1, text: t.slice(s, s + size) });
      if (s + size >= t.length) break;
    }
  });
  return chunks;
}

// Embeddings are deterministic for the same text and model, so cache them by content hash.
export async function embedChunks(chunks: Chunk[], cacheDir = "out/cache") {
  const key = createHash("sha1").update(EMBED_MODEL).update(JSON.stringify(chunks.map((c) => c.text))).digest("hex");
  const file = `${cacheDir}/emb_${key}.json`;
  let vecs: number[][];
  if (existsSync(file)) vecs = JSON.parse(await readFile(file, "utf8"));
  else {
    vecs = await embed(chunks.map((c) => c.text), "doc");
    await mkdir(cacheDir, { recursive: true });
    await writeFile(file, JSON.stringify(vecs));
  }
  chunks.forEach((c, i) => (c.vec = vecs[i]));
  return chunks;
}

// Cosine similarity: compares direction, not length, so a long chunk isn't favoured just for being long.
export function cosine(a: number[], b: number[]) {
  let d = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; na += a[i] ** 2; nb += b[i] ** 2; }
  return d / (Math.sqrt(na) * Math.sqrt(nb));
}

const queryCache = new Map<string, number[]>();

// Embed every query once, up front. Mixing embed and chat calls per requirement can make Ollama swap the two
// models in and out of GPU memory, which costs seconds per requirement on an 8 GB card.
export async function warmQueries(queries: string[]) {
  const todo = queries.filter((q) => !queryCache.has(q));
  if (!todo.length) return;
  const vecs = await embed(todo, "query");
  todo.forEach((q, i) => queryCache.set(q, vecs[i]));
}
export async function topK(query: string, chunks: Chunk[], k = 4) {
  let q = queryCache.get(query);
  if (!q) { [q] = await embed([query], "query"); queryCache.set(query, q); }
  return [...chunks].sort((a, b) => cosine(q!, b.vec!) - cosine(q!, a.vec!)).slice(0, k);
}

// Add the chunk that follows each hit. Bids often restate the question and answer it right after, so a hit on the
// question tends to leave the answer in the next chunk (or on the next page). Keeps document order, no duplicates.
export function withNeighbours(hits: Chunk[], chunks: Chunk[], after = 1) {
  const idx = new Set<number>();
  for (const h of hits) {
    const i = chunks.indexOf(h);
    for (let j = i; j <= Math.min(i + after, chunks.length - 1); j++) idx.add(j);
  }
  return [...idx].sort((a, b) => a - b).map((i) => chunks[i]);
}
