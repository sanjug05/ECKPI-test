// Minimal RFC4180 CSV parser — handles quoted fields, embedded commas/newlines, doubled quotes.
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += c;
      }
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\r') {
      // skip, \n handles the row break
    } else if (c === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += c;
    }
  }
  if (field.length || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

// Turns parsed rows into [{header: value, ...}, ...], skipping fully-blank rows.
function csvToRecords(rows) {
  const header = rows[0].map((h) => h.trim());
  const records = [];
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r];
    const hasContent = row.some((v) => (v || '').trim().length > 0);
    if (!hasContent) continue;
    const rec = {};
    for (let c = 0; c < header.length; c++) {
      rec[header[c]] = (row[c] !== undefined ? row[c] : '').trim();
    }
    records.push(rec);
  }
  return records;
}

module.exports = { parseCsv, csvToRecords };
