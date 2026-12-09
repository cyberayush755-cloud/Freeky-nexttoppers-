export interface CsvParseResult {
  headers: string[];
  rows: Array<Record<string, string>>;
}

/**
 * RFC-4180 compliant CSV parser supporting UTF-8 BOM, quoted fields,
 * escaped double quotes (""), embedded commas, and multi-line values.
 */
export function parseCsvText(input: string): CsvParseResult {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const records: string[][] = [];
  let currentRow: string[] = [];
  let currentField = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];

    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          currentField += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        currentField += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      currentRow.push(currentField);
      currentField = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') {
        i += 1;
      }
      currentRow.push(currentField);
      records.push(currentRow);
      currentRow = [];
      currentField = '';
    } else if (ch === '\n') {
      currentRow.push(currentField);
      records.push(currentRow);
      currentRow = [];
      currentField = '';
    } else {
      currentField += ch;
    }
  }

  if (inQuotes) {
    throw new Error('Malformed CSV: unterminated quoted field.');
  }

  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField);
    records.push(currentRow);
  }

  const nonEmptyRecords = records.filter((row) => row.some((cell) => cell.trim() !== ''));
  if (nonEmptyRecords.length === 0) {
    return { headers: [], rows: [] };
  }

  const rawHeaders = nonEmptyRecords[0].map((h) => h.trim());
  const normalizedHeaders = rawHeaders.map((h) =>
    h
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
  );

  const rows: Array<Record<string, string>> = [];
  for (let r = 1; r < nonEmptyRecords.length; r += 1) {
    const cells = nonEmptyRecords[r];
    const obj: Record<string, string> = {};
    for (let c = 0; c < normalizedHeaders.length; c += 1) {
      const key = normalizedHeaders[c];
      if (!key) continue;
      obj[key] = (cells[c] ?? '').trim();
    }
    rows.push(obj);
  }

  return { headers: normalizedHeaders.filter(Boolean), rows };
}
