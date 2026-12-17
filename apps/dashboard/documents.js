import { parse } from '../../node_modules/csv-parse/dist/esm/sync.js';

export function delimitedRows(text, delimiter) {
  let rows;
  try {
    rows = parse(text, { delimiter, skip_empty_lines: true, trim: true });
  } catch {
    throw new Error('Check the delimiter, quotes and column count in each row.');
  }
  return rows;
}

function scenarios(text, delimiter) {
  const rows = delimitedRows(text, delimiter);
  const headers = (rows.shift() || []).map((name) => name.toLowerCase().trim());
  const steps = headers.findIndex((name) => /^(test )?steps?$/.test(name));
  const expected = headers.findIndex((name) => /^expected( results?)?$/.test(name));
  if (steps < 0 || expected < 0 || !rows.length)
    throw new Error('Include Steps and Expected Result columns and at least one test case.');
  return rows
    .map((row, index) => {
      const actions = row[steps]
        .split(/[\n|]/)
        .map((step) => step.trim().replace(/^(?:[-*]|\d+[.)])\s+/, ''))
        .filter(Boolean)
        .map((step) =>
          step.replace(/^(click|fill|reload|choose|see|absent|available)\b/i, (verb) => verb.toLowerCase()),
        );
      const result = row[expected].trim();
      if (!result || /[\n|]/.test(result))
        throw new Error(`Row ${index + 2} needs one expected result without line breaks or pipes.`);
      const assertion = result.match(/^(see|available|absent|ocr|image|status|json|outcome) /i);
      actions.push(
        assertion ? assertion[0].toLowerCase() + result.slice(assertion[0].length) : 'see ' + result,
      );
      return actions.join(' | ');
    })
    .join('\n');
}

export async function importDocument(file) {
  const extension = file.name.match(/\.(txt|md|markdown|csv|tsv)$/i)?.[1].toLowerCase();
  if (!extension) throw new Error('Choose a TXT, Markdown, CSV or TSV file.');
  if (file.size > 1024 * 1024) throw new Error('Choose a file up to 1 MB.');
  let text = await readText(file);
  if (extension === 'csv' || extension === 'tsv') text = scenarios(text, extension === 'csv' ? ',' : '\t');
  else text = text.trim();
  if (text.length > 16000) throw new Error('Split requirements into batches of up to 16,000 characters.');
  return text;
}

export async function readText(file) {
  const bytes = await file.arrayBuffer();
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new Error('Save the file as UTF-8 text.');
  }
  if (text.includes('\0')) throw new Error('Choose a UTF-8 text file.');
  text = text.replace(/\r\n?/g, '\n');
  if (!text.trim()) throw new Error('The document is empty.');
  return text;
}
