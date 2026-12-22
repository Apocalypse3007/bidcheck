import { readFile } from "node:fs/promises";
import { getDocumentProxy } from "unpdf";

export type ParsedPdf = {
  pages: string[]; // index 0 = page 1
  tinyText: { page: number; text: string }[]; // text drawn below MIN_FONT_PT: unreadable to a human reviewer
  emptyPages: number[]; // no text layer, usually scanned images
};

const MIN_FONT_PT = 3;

// Reads each page's text items directly so we also see font sizes, which plain extractText() throws away.
// That is what lets us flag hidden text (Step 10): white or 1-pt text is in the text layer but not visible.
// Font colour is not in the text layer at all, so white text at a normal size would need rendering to detect.
export async function parsePdf(path: string): Promise<ParsedPdf> {
  const pdf = await getDocumentProxy(new Uint8Array(await readFile(path)));
  const pages: string[] = [];
  const tinyText: ParsedPdf["tinyText"] = [];
  const emptyPages: number[] = [];
  for (let n = 1; n <= pdf.numPages; n++) {
    const content = await (await pdf.getPage(n)).getTextContent();
    let text = "";
    let tiny = "";
    for (const it of content.items as any[]) {
      if (typeof it.str !== "string") continue;
      text += it.str + (it.hasEOL ? "\n" : "");
      const size = Math.hypot(it.transform[2], it.transform[3]); // vertical scale = font size in points
      if (it.str.trim() && size < MIN_FONT_PT) tiny += it.str;
    }
    pages.push(text);
    if (tiny.trim()) tinyText.push({ page: n, text: tiny.trim() });
    if (!text.trim()) emptyPages.push(n);
  }
  return { pages, tinyText, emptyPages };
}
