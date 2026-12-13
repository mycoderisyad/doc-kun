import { DocKunError, type RenderBundle } from '@doc-kun/contracts';
import type { PdfOptions } from './export.js';
import { isolatedPage, type Images } from './assets.js';
import { checkContent } from './leakage.js';
import type { View } from './model.js';
import { destinationPages } from './pdf-pages.js';
import { printHtml } from './print.js';

export function printPdf(bundle: RenderBundle, view: View, images: Images, options: PdfOptions) {
  const { timeoutMs } = options;
  const source = printHtml(view, images);
  return isolatedPage(async (page) => {
    await page.setContent(source);
    const content = await page.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all(Array.from(document.images, (img) => img.decode()));
      return document.body.innerText;
    });
    checkContent(bundle, content);
    // Page size, margins and the running header and footer come from the @page rules.
    const print = async () => {
      const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true, outline: true, tagged: true });
      if (!pdf.subarray(0, 4).equals(Buffer.from('%PDF')))
        throw new DocKunError('execution_failed', 'Chromium returned invalid PDF data.');
      return pdf;
    };
    // The contents page lists printed page numbers, known only after layout. Print once,
    // read where each chapter landed, fill the reserved slots and print again.
    let pdf = await print();
    let pages = destinationPages(pdf);
    for (let pass = 0; pass < 2 && pages.size; pass++) {
      await page.evaluate((entries) => {
        const numbers = new Map(entries);
        for (const slot of document.querySelectorAll<HTMLElement>('[data-page]'))
          slot.textContent = String(numbers.get(slot.dataset.page ?? '') ?? '');
      }, [...pages]);
      pdf = await print();
      const settled = destinationPages(pdf);
      const same = settled.size === pages.size && [...settled].every(([anchor, n]) => pages.get(anchor) === n);
      pages = settled;
      if (same) break;
    }
    return pdf;
  }, timeoutMs);
}
