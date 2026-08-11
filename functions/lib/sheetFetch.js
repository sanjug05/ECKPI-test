const { parseCsv, csvToRecords } = require('./csv');

// Fetches one tab of a public ("anyone with the link") Google Sheet as CSV.
// Server-side only — the gviz endpoint has no CORS headers, so this cannot run in the browser.
async function fetchSheetTab(sheetId, tabName) {
  const url =
    `https://docs.google.com/spreadsheets/d/${encodeURIComponent(sheetId)}/gviz/tq` +
    `?tqx=out:csv&sheet=${encodeURIComponent(tabName)}`;

  let res;
  try {
    res = await fetch(url, { redirect: 'follow' });
  } catch (err) {
    return { ok: false, error: `Could not reach Google Sheets: ${err.message}` };
  }

  if (!res.ok) {
    return {
      ok: false,
      error:
        res.status === 400
          ? `Tab "${tabName}" not found in the sheet (or the sheet isn't shared "Anyone with the link").`
          : `Google Sheets returned HTTP ${res.status}.`,
    };
  }

  const text = await res.text();
  if (text.trim().startsWith('<')) {
    return { ok: false, error: `Unexpected response fetching tab "${tabName}" — sheet may not be publicly viewable.` };
  }

  const rows = parseCsv(text);
  if (!rows.length || !rows[0].length) {
    return { ok: false, error: `Tab "${tabName}" appears to be empty.` };
  }

  const records = csvToRecords(rows);
  return { ok: true, header: rows[0].map((h) => h.trim()), records };
}

module.exports = { fetchSheetTab };
