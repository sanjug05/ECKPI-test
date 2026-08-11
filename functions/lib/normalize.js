const crypto = require('crypto');

function normKey(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

// Builds a getter that tolerates the sheet's real-world messiness: trailing
// spaces, inconsistent capitalization, misspellings ("Souce of Enquiry").
// aliases: canonicalName -> [acceptable raw header variants]
function makeGetter(header, aliases) {
  const normalizedHeader = header.map(normKey);
  const resolved = {};
  for (const [canonical, variants] of Object.entries(aliases)) {
    let idx = -1;
    for (const variant of variants) {
      idx = normalizedHeader.indexOf(normKey(variant));
      if (idx !== -1) break;
    }
    resolved[canonical] = idx;
  }
  return {
    get: (record, canonical) => {
      const idx = resolved[canonical];
      if (idx === -1 || idx === undefined) return '';
      const key = header[idx];
      return (record[key] || '').trim();
    },
    missing: Object.entries(resolved)
      .filter(([, idx]) => idx === -1)
      .map(([canonical]) => canonical),
  };
}

const STAGE_ALIASES = {
  'Won': ['Won', 'won'],
  'Lost': ['Lost', 'lost'],
  'Quoted': ['Quoted', 'quoted'],
  'Quoting': ['Quoting', 'quoting'],
  'Brand Building': ['Brand Building'],
};
function normalizeStage(raw) {
  const key = String(raw || '').trim().toLowerCase();
  if (!key) return { value: '', flagged: false };
  for (const [canonical, variants] of Object.entries(STAGE_ALIASES)) {
    if (variants.some((v) => v.toLowerCase() === key)) return { value: canonical, flagged: false };
  }
  // Unrecognized value — keep it, but flag so the UI can surface it rather than silently drop it.
  return { value: raw.trim(), flagged: true };
}

// The sheet's "List" tab shows two coexisting territory schemes: legacy (T1-T7)
// and current (N1-N7 / E1-E4 / GX / CPT / W1 / S1 / Corporate Marketing / Sales Marketing).
// We don't collapse one into the other (no business rule confirms a mapping) — we
// just classify which scheme a code belongs to so the dashboard can group/filter correctly,
// and flag anything that matches neither.
const CURRENT_SCHEME = new Set(['N1', 'N2', 'N3', 'N4', 'N5', 'N6', 'N7', 'E1', 'E2', 'E3', 'E4', 'GX', 'CPT', 'W1', 'S1', 'Corporate Marketing', 'Sales Marketing']);
const LEGACY_SCHEME = new Set(['T1', 'T2A', 'T2B', 'T3', 'T4', 'T5', 'T6', 'T7']);
function normalizeTerritory(raw) {
  const value = String(raw || '').trim();
  if (!value) return { value: '', scheme: 'unknown', flagged: false };
  if (CURRENT_SCHEME.has(value)) return { value, scheme: 'current', flagged: false };
  if (LEGACY_SCHEME.has(value)) return { value, scheme: 'legacy', flagged: false };
  return { value, scheme: 'unrecognized', flagged: true };
}

function rowHash(obj) {
  const stable = JSON.stringify(obj, Object.keys(obj).sort());
  return crypto.createHash('sha1').update(stable).digest('hex').slice(0, 20);
}

const LEAD_ALIASES = {
  createDateTime: ['Create Date & Time'],
  name: ['Name'],
  firmName: ['Firm Name'],
  customerType: ['Customer Type'],
  mobileNumber: ['Mobile Number'],
  ageGroup: ['Age Group'],
  purpose: ['Purpose'],
  typeOfProject: ['Type of Project'],
  location: ['Location'],
  territory: ['Territory'],
  sourceOfEnquiry: ['Souce of Enquiry', 'Source of Enquiry'],
  teams: ['Teams'],
  enquiryMedium: ['Enquiry Medium'],
  salesRepresentative: ['Sales Representative'],
  dealerName: ['Dealer Name'],
  quoteValue: ['Quote Value, Rs lacs', 'Quote Value Rs lacs'],
  dateFirstQuoted: ['Date first Quoted'],
  wonValue: ['Won Value, Rs Lacs', 'Won Value Rs Lacs'],
  dateOfWon: ['Date of Won'],
  lostValue: ['Lost Value, Rs Lacs', 'Lost Value Rs Lacs'],
  dateOfLost: ['Date of Lost'],
  reasonForLost: ['Reason for Lost'],
  stage: ['Stage'],
  statusUpdate: ['Status Update'],
};

const VISIT_ALIASES = {
  sNo: ['S.No'],
  salesPerson: ['Sales Person Live'],
  territory: ['Territory'],
  customerType: ['Customer Type'],
  contactPersonName: ['Contact Person Name'],
  contactNo: ['Contact No'],
  visitDate: ['Visit Date'],
  plannedUnplanned: ['PLANNED/UNPLANNED'],
  currentStatus: ['Current Status'],
  visitPlanFy: ['Visit Plan FY'],
  visitPlanMonth: ['Visit Plan Month'],
};

function normalizeLeadRecord(record, header, ecId) {
  const { get, missing } = makeGetter(header, LEAD_ALIASES);
  const stage = normalizeStage(get(record, 'stage'));
  const territory = normalizeTerritory(get(record, 'territory'));
  const base = {
    ecId,
    createDateTime: get(record, 'createDateTime'),
    name: get(record, 'name'),
    firmName: get(record, 'firmName'),
    customerType: get(record, 'customerType'),
    mobileNumber: get(record, 'mobileNumber'),
    ageGroup: get(record, 'ageGroup'),
    purpose: get(record, 'purpose'),
    typeOfProject: get(record, 'typeOfProject'),
    location: get(record, 'location'),
    territory: territory.value,
    territoryScheme: territory.scheme,
    territoryFlagged: territory.flagged,
    sourceOfEnquiry: get(record, 'sourceOfEnquiry'),
    teams: get(record, 'teams'),
    enquiryMedium: get(record, 'enquiryMedium'),
    salesRepresentative: get(record, 'salesRepresentative'),
    dealerName: get(record, 'dealerName'),
    quoteValue: parseFloat(get(record, 'quoteValue')) || 0,
    dateFirstQuoted: get(record, 'dateFirstQuoted'),
    wonValue: parseFloat(get(record, 'wonValue')) || 0,
    dateOfWon: get(record, 'dateOfWon'),
    lostValue: parseFloat(get(record, 'lostValue')) || 0,
    dateOfLost: get(record, 'dateOfLost'),
    reasonForLost: get(record, 'reasonForLost'),
    stage: stage.value,
    stageFlagged: stage.flagged,
  };
  const id = rowHash({ ecId, createDateTime: base.createDateTime, mobileNumber: base.mobileNumber, name: base.name });
  return { id, doc: base, missingHeaders: missing };
}

function normalizeVisitRecord(record, header, ecId) {
  const { get, missing } = makeGetter(header, VISIT_ALIASES);
  const territory = normalizeTerritory(get(record, 'territory'));
  const base = {
    ecId,
    sNo: get(record, 'sNo'),
    salesPerson: get(record, 'salesPerson'),
    territory: territory.value,
    territoryScheme: territory.scheme,
    territoryFlagged: territory.flagged,
    customerType: get(record, 'customerType'),
    contactPersonName: get(record, 'contactPersonName'),
    contactNo: get(record, 'contactNo'),
    visitDate: get(record, 'visitDate'),
    plannedUnplanned: get(record, 'plannedUnplanned'),
    currentStatus: get(record, 'currentStatus'),
    visitPlanFy: get(record, 'visitPlanFy'),
    visitPlanMonth: get(record, 'visitPlanMonth'),
  };
  const id = rowHash({ ecId, sNo: base.sNo, visitDate: base.visitDate, contactPersonName: base.contactPersonName });
  return { id, doc: base, missingHeaders: missing };
}

module.exports = {
  normalizeLeadRecord,
  normalizeVisitRecord,
  normalizeStage,
  normalizeTerritory,
  rowHash,
  LEAD_ALIASES,
  VISIT_ALIASES,
};
