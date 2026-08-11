const { fetchSheetTab } = require('./sheetFetch');
const { normalizeLeadRecord, normalizeVisitRecord } = require('./normalize');

const LEADS_COLLECTION = 'ec_leads';
const VISITS_COLLECTION = 'ec_visits';
const BATCH_LIMIT = 450; // stay under Firestore's 500-op batch cap

// Some rows share the same natural key (same timestamp+mobile+name — genuine
// re-submissions in the source Form, not our bug — see 84/5095 collisions
// found against real Delhi data). Disambiguate deterministically by order of
// appearance so no row is silently dropped or overwritten.
function disambiguateIds(normalizedRows) {
  const seenCount = new Map();
  return normalizedRows.map(({ id, doc, missingHeaders }) => {
    const n = (seenCount.get(id) || 0) + 1;
    seenCount.set(id, n);
    return { id: n === 1 ? id : `${id}-${n}`, doc, missingHeaders };
  });
}

async function diffAndWrite(db, collectionName, ecId, normalizedRowsIn) {
  const normalizedRows = disambiguateIds(normalizedRowsIn);
  const existing = new Map();
  const snap = await db.collection(collectionName).where('ecId', '==', ecId).select('_contentHash').get();
  snap.forEach((d) => existing.set(d.id, d.get('_contentHash')));

  const seenIds = new Set();
  const toWrite = [];
  for (const { id, doc } of normalizedRows) {
    seenIds.add(id);
    const contentHash = require('./normalize').rowHash(doc);
    if (existing.get(id) === contentHash) continue; // unchanged, skip write
    toWrite.push({ id, doc: { ...doc, _contentHash: contentHash, _syncedAt: new Date(), _stale: false } });
  }

  const staleIds = [...existing.keys()].filter((id) => !seenIds.has(id));

  let batch = db.batch();
  let ops = 0;
  const flushIfNeeded = async () => {
    if (ops >= BATCH_LIMIT) {
      await batch.commit();
      batch = db.batch();
      ops = 0;
    }
  };

  for (const { id, doc } of toWrite) {
    batch.set(db.collection(collectionName).doc(id), doc, { merge: false });
    ops++;
    await flushIfNeeded();
  }
  for (const id of staleIds) {
    batch.set(db.collection(collectionName).doc(id), { _stale: true, _staleSince: new Date() }, { merge: true });
    ops++;
    await flushIfNeeded();
  }
  if (ops > 0) await batch.commit();

  return { total: normalizedRows.length, written: toWrite.length, unchanged: normalizedRows.length - toWrite.length, newlyStale: staleIds.length };
}

// Syncs one Experience Centre's Google Sheet into Firestore. Returns a
// validation result matching the checklist shape from the product spec
// (connection / required tabs / headers / records available).
async function syncExperienceCentre(db, ecId) {
  const ecSnap = await db.collection('experienceCentres').doc(ecId).get();
  if (!ecSnap.exists) {
    return { ok: false, ecId, errors: [`Experience Centre "${ecId}" has no configuration document.`] };
  }
  const config = ecSnap.data();
  const checks = { connection: false, requiredTabsFound: false, headersMatched: false, recordsAvailable: false };
  const errors = [];

  if (!config.googleSheetId) {
    return { ok: false, ecId, checks, errors: ['No Google Sheet connected to this Experience Centre yet.'] };
  }
  const tabs = config.sheetTabs || { leads: 'Exp. Centre Footfall Entries', visits: 'Visitor Plan Sheet' };

  const [leadsResult, visitsResult] = await Promise.all([
    fetchSheetTab(config.googleSheetId, tabs.leads),
    fetchSheetTab(config.googleSheetId, tabs.visits),
  ]);

  if (!leadsResult.ok) errors.push(`Leads tab: ${leadsResult.error}`);
  if (!visitsResult.ok) errors.push(`Visits tab: ${visitsResult.error}`);
  if (errors.length) {
    await writeSyncStatus(db, ecId, { status: 'error', checks, errors, counts: null });
    return { ok: false, ecId, checks, errors };
  }
  checks.connection = true;
  checks.requiredTabsFound = true;

  const leadRows = leadsResult.records.map((r) => normalizeLeadRecord(r, leadsResult.header, ecId));
  const visitRows = visitsResult.records.map((r) => normalizeVisitRecord(r, visitsResult.header, ecId));

  const missingLeadHeaders = leadRows[0] ? leadRows[0].missingHeaders : [];
  const missingVisitHeaders = visitRows[0] ? visitRows[0].missingHeaders : [];
  if (missingLeadHeaders.length || missingVisitHeaders.length) {
    if (missingLeadHeaders.length) errors.push(`Leads tab missing expected columns: ${missingLeadHeaders.join(', ')}`);
    if (missingVisitHeaders.length) errors.push(`Visits tab missing expected columns: ${missingVisitHeaders.join(', ')}`);
  } else {
    checks.headersMatched = true;
  }

  if (!leadRows.length && !visitRows.length) {
    errors.push('No records found in either tab.');
  } else {
    checks.recordsAvailable = true;
  }

  const leadCounts = await diffAndWrite(db, LEADS_COLLECTION, ecId, leadRows);
  const visitCounts = await diffAndWrite(db, VISITS_COLLECTION, ecId, visitRows);

  const flaggedLeads = leadRows.filter((r) => r.doc.stageFlagged || r.doc.territoryFlagged).length;
  const flaggedVisits = visitRows.filter((r) => r.doc.territoryFlagged).length;

  const ok = checks.connection && checks.requiredTabsFound && checks.recordsAvailable;
  const result = {
    ok,
    ecId,
    checks,
    errors,
    counts: { leads: leadCounts, visits: visitCounts },
    flagged: { leads: flaggedLeads, visits: flaggedVisits },
  };
  await writeSyncStatus(db, ecId, { status: ok ? 'success' : 'error', checks, errors, counts: result.counts, flagged: result.flagged });
  return result;
}

async function writeSyncStatus(db, ecId, { status, checks, errors, counts, flagged }) {
  await db.collection('ec_sync_status').doc(ecId).set(
    {
      status,
      checks,
      errors,
      counts: counts || null,
      flagged: flagged || null,
      lastSyncedAt: new Date(),
    },
    { merge: false }
  );
}

module.exports = { syncExperienceCentre, LEADS_COLLECTION, VISITS_COLLECTION };
