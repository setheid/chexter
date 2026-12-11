// Draws the invented receipt images (Phase 6 T5) from their text, in
// apps/backend/test/fixtures/receipt-images/receipts.json: a paper receipt, two
// overlapping screenshots of an online order's receipt page, and a photo of a
// crumpled receipt at an angle. The e2e specs choose them on the Photo tab,
// and `pnpm llm:eval -- --kind receipt` reads them with the real model.
//
//   pnpm receipts:render
//
// Run it after changing the text, and commit the images with it. Every store,
// item and code in them is invented: no real receipt goes in the repo.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { chromium } from "@playwright/test";

type Style = "paper" | "order" | "photo";
type Receipts = { receipts: { name: string; style: Style; images: { file: string; lines: string[] }[] }[] };

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const folder = join(root, "apps/backend/test/fixtures/receipt-images");
const { receipts } = JSON.parse(readFileSync(join(folder, "receipts.json"), "utf8")) as Receipts;

function escape(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** A paper receipt's lines, monospaced on a narrow strip. */
function paper(lines: string[]): string {
  return `<pre class="paper">${lines.map(escape).join("\n")}</pre>`;
}

/** An order page as a phone shows it: "# " a title, "## " a heading, "---" a rule. */
function order(lines: string[]): string {
  const body = lines
    .map((line) => {
      if (line.startsWith("## ")) return `<h2>${escape(line.slice(3))}</h2>`;
      if (line.startsWith("# ")) return `<h1>${escape(line.slice(2))}</h1>`;
      if (line === "---") return "<hr>";
      return `<p>${escape(line)}</p>`;
    })
    .join("");
  return `<main class="order">${body}</main>`;
}

const STYLES = `
  body { margin: 0; }
  .paper { margin: 0; padding: 28px 22px; width: max-content; background: #fbfaf6; color: #222;
    font: 15px/1.45 "Courier New", monospace; }
  .order { box-sizing: border-box; width: 390px; padding: 16px 20px; background: #fff; color: #1d1d1f;
    font: 15px/1.35 -apple-system, "Helvetica Neue", Arial, sans-serif; }
  .order h1 { margin: 4px 0 2px; font-size: 22px; }
  .order h2 { margin: 14px 0 6px; font-size: 18px; }
  .order p { margin: 3px 0; }
  .order hr { margin: 12px 0; border: 0; border-top: 1px solid #ddd; }
  .table { display: inline-block; padding: 60px 70px; background: linear-gradient(135deg, #6b5a49, #8a7560); }
  .table .paper { transform: rotate(-3deg); box-shadow: 4px 6px 14px rgba(0, 0, 0, 0.45);
    filter: blur(0.4px) contrast(0.92); background: linear-gradient(170deg, #fdfcf7 0%, #ecebe4 48%, #fbfaf4 52%, #f1efe8 100%); }
`;

/**
 * Pixels per CSS pixel. The paper receipt is drawn as a phone's camera would
 * take it, taller than the 2,000 px the app scales a photo to, so the e2e spec
 * sees it scaled; the screenshots are a phone's own size.
 */
const SCALE: Record<Style, number> = { paper: 3, order: 2, photo: 2 };

const browser = await chromium.launch();
try {
  for (const receipt of receipts) {
    const page = await browser.newPage({ deviceScaleFactor: SCALE[receipt.style] });
    for (const image of receipt.images) {
      const drawn =
        receipt.style === "order"
          ? order(image.lines)
          : receipt.style === "photo"
            ? `<div class="table">${paper(image.lines)}</div>`
            : paper(image.lines);
      await page.setContent(`<!doctype html><style>${STYLES}</style><div id="shot">${drawn}</div>`);
      const target = page.locator("#shot > *");
      await target.screenshot({ path: join(folder, image.file), type: "jpeg", quality: 80 });
      console.log(`Drew ${image.file}`);
    }
    await page.close();
  }
} finally {
  await browser.close();
}
