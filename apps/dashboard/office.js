// Extract text only. Never follow external relationships, render markup or evaluate formulas.
const nodes = (root, tag) => Array.from(root.getElementsByTagNameNS('*', tag));
const runs = (root) =>
  Array.from(root.getElementsByTagNameNS('*', '*'))
    .map((node) => (node.localName === 't' ? node.textContent : node.localName === 'br' ? '\n' : ''))
    .join('');

async function word(xml) {
  const doc = await xml('word/document.xml');
  const sections = [];
  let paragraphs = [];
  const flush = () => {
    if (paragraphs.some((line) => line.trim())) sections.push({ text: paragraphs.join('\n') });
    paragraphs = [];
  };
  let table = 0;
  const body = nodes(doc, 'body')[0];
  if (!body) throw Error('No Word document body found.');
  for (const block of body.children) {
    if (block.localName === 'p') paragraphs.push(runs(block));
    if (block.localName === 'tbl') {
      flush();
      const rows = nodes(block, 'tr').map((row) =>
        nodes(row, 'tc').map((cell) => nodes(cell, 'p').map(runs).join('\n')),
      );
      sections.push({ name: 'Table ' + ++table, rows });
    }
  }
  flush();
  return sections;
}

async function excel(xml, files) {
  const workbook = await xml('xl/workbook.xml');
  const relationships = nodes(await xml('xl/_rels/workbook.xml.rels'), 'Relationship');
  const shared = files.has('xl/sharedStrings.xml')
    ? nodes(await xml('xl/sharedStrings.xml'), 'si').map(runs)
    : [];
  const sections = [];
  let chars = 0;
  for (const sheet of nodes(workbook, 'sheet')) {
    if (['hidden', 'veryHidden'].includes(sheet.getAttribute('state'))) continue;
    const id = Array.from(sheet.attributes).find((a) => a.localName === 'id')?.value;
    const ref = relationships.find((r) => r.getAttribute('Id') === id);
    const target = ref?.getAttribute('Target') || '';
    if (!/^(?:\/xl\/)?worksheets\/[\w.-]+\.xml$/.test(target)) continue;
    const doc = await xml(target.startsWith('/') ? target.slice(1) : 'xl/' + target);
    const rows = [],
      rowNumbers = [];
    for (const row of nodes(doc, 'row')) {
      if (['1', 'true'].includes(row.getAttribute('hidden'))) continue;
      const values = [];
      for (const cell of nodes(row, 'c')) {
        const letters = cell.getAttribute('r')?.match(/^[A-Z]+/)?.[0];
        const index = letters
          ? [...letters].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1
          : values.length;
        if (index >= 256) throw Error('Keep worksheets to 256 columns.');
        const type = cell.getAttribute('t');
        const raw = nodes(cell, 'v')[0]?.textContent || '';
        const value = type === 's' ? shared[raw] : type === 'inlineStr' ? runs(cell) : raw;
        if (typeof value !== 'string') throw Error('Invalid shared string in workbook.');
        chars += value.length;
        if (chars > 2000000) throw Error('Split this workbook into smaller files.');
        values[index] = value;
      }
      if (values.some((v) => v.trim())) {
        rows.push(values);
        rowNumbers.push(Number(row.getAttribute('r')) || rows.length);
      }
    }
    if (rows.length) sections.push({ name: sheet.getAttribute('name'), rows, rowNumbers });
  }
  return sections;
}

export async function officeSections(file, extension) {
  await import('./zip.min.js');
  const { ZipReader, BlobReader } = globalThis.zip;
  const reader = new ZipReader(new BlobReader(file), { useWebWorkers: false });
  try {
    const files = new Map();
    for await (const entry of reader.getEntriesGenerator()) {
      if (files.size >= 2000 || files.has(entry.filename)) throw Error('Unsupported Office archive.');
      files.set(entry.filename, entry);
    }
    let budget = 12 * 1024 * 1024;
    async function xml(path) {
      const entry = files.get(path);
      if (!entry || entry.encrypted) throw Error('Choose an unencrypted DOCX or XLSX file.');
      const limit = 'Split this Office file into smaller documents (12 MB expanded XML limit).';
      if (entry.uncompressedSize > budget) throw Error(limit);
      const parts = [];
      await entry.getData(
        new WritableStream({
          write(chunk) {
            budget -= chunk.byteLength;
            if (budget < 0) throw Error(limit);
            parts.push(chunk);
          },
        }),
        { checkSignature: true },
      );
      const text = await new Blob(parts).text();
      if (/<!DOCTYPE/i.test(text)) throw Error('Unsupported XML declaration.');
      const doc = new DOMParser().parseFromString(text, 'application/xml');
      if (nodes(doc, 'parsererror').length) throw Error('Invalid Office XML.');
      return doc;
    }
    return await (extension === 'docx' ? word(xml) : excel(xml, files));
  } finally {
    await reader.close();
  }
}

export async function pdfSections(file) {
  const pdf = await import('./pdf.min.mjs');
  pdf.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs';
  const task = pdf.getDocument({
    data: await file.arrayBuffer(),
    useWasm: false,
    disableFontFace: true,
    standardFontDataUrl: new URL('/pdf-fonts/', location.origin).href,
  });
  try {
    const doc = await task.promise;
    if (doc.numPages > 100) throw Error('Split PDFs into batches of 100 pages or fewer.');
    const sections = [];
    let chars = 0;
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const { items } = await page.getTextContent();
      let text = '';
      for (const item of items) {
        text += item.str + (item.hasEOL ? '\n' : '');
      }
      chars += text.length;
      if (chars > 1000000) throw Error('Split this PDF into smaller files.');
      sections.push({ name: 'Page ' + i, text: text.trim() });
      page.cleanup();
    }
    if (!sections.some((section) => section.text))
      throw Error('No readable PDF text. Run OCR on scanned pages first.');
    return sections;
  } finally {
    await task.destroy();
  }
}
