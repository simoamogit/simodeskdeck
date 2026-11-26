import test from 'node:test';
import assert from 'node:assert/strict';
import { PdfStore } from './pdfs.js';
import { renderAlbumArtPng } from './pngRenderer.js';
import { SignatureStore } from './signatures.js';

test('PdfStore signs single and multiple PDFs in batch', async () => {
  const pdfs = new PdfStore();
  const sigs = new SignatureStore();
  const samplePng = renderAlbumArtPng([22, 36, 92], [22, 36, 92], [22, 36, 92]);
  const sig = sigs.add('Mario Rossi', samplePng);

  const tree = await pdfs.getTree();
  const allFiles = tree.roots[0].d.flatMap((d: any) => d.f);
  assert.ok(allFiles.length >= 2);

  const batchResults = await pdfs.batchSignPdf(
    [allFiles[0].id, allFiles[1].id],
    [{ page: 0, x: 0.6, y: 0.75, w: 0.25, sig: sig.id }],
    (sid) => sigs.getPng(sid)
  );

  assert.equal(batchResults.length, 2);
  assert.ok(batchResults[0].name.endsWith('-firmato.pdf'));
  assert.ok(batchResults[1].name.endsWith('-firmato.pdf'));

  const dl = await pdfs.getDownload(batchResults[0].id);
  assert.ok(dl && dl.bytes && dl.bytes.byteLength > 500);
});
