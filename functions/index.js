const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { logger } = require('firebase-functions');

const { syncExperienceCentre } = require('./lib/sync');
const { LEGACY_SEED } = require('./lib/legacySeed');

initializeApp();
const db = getFirestore();

async function assertAdmin(auth) {
  if (!auth) throw new HttpsError('unauthenticated', 'Sign in required.');
  const userDoc = await db.collection('users').doc(auth.uid).get();
  if (!userDoc.exists || userDoc.data().role !== 'admin') {
    throw new HttpsError('permission-denied', 'Admin role required.');
  }
}

// One-time self-provisioning for the 3 accounts that already exist in
// Firebase Auth from before this Firestore-backed role model existed. Only
// ever grants access matching what EC_CONFIG already hardcoded client-side —
// this is a like-for-like migration, not a new privilege grant, and only
// works for emails on this exact list. Anyone else gets nothing.
exports.bootstrapLegacyUser = onCall({ region: 'asia-south1' }, async (request) => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in required.');
  const { uid, token } = request.auth;
  const email = (token.email || '').toLowerCase();

  const existing = await db.collection('users').doc(uid).get();
  if (existing.exists) return { created: false, user: existing.data() };

  const seed = LEGACY_SEED[email];
  if (!seed) {
    throw new HttpsError('permission-denied', 'No pre-existing access record for this account.');
  }
  const userDoc = { email, name: seed.name, role: seed.role, ecIds: seed.ecs, createdAt: new Date(), createdBy: 'bootstrapLegacyUser' };
  await db.collection('users').doc(uid).set(userDoc);
  return { created: true, user: userDoc };
});

// Idempotent — safe to call repeatedly. Seeds the two known centres so Phase
// 4-6 have configuration to read; Bangalore has no sheet yet (per Sanju:
// "same file will also be made for Bangalore" — not created yet).
exports.bootstrapInitialCentres = onCall({ region: 'asia-south1' }, async (request) => {
  await assertAdmin(request.auth);
  const centres = {
    delhi: {
      name: 'Delhi Experience Centre (DEC)',
      city: 'Delhi',
      code: 'delhi',
      status: 'active',
      googleSheetId: '1l5zJnrBfQ9AQ3BfwgapmxziYOWg6TclWo3C0lmYQiFM',
      sheetTabs: { leads: 'Exp. Centre Footfall Entries', visits: 'Visitor Plan Sheet' },
    },
    bangalore: {
      name: 'Bangalore Experience Centre (BEC)',
      city: 'Bangalore',
      code: 'bangalore',
      status: 'pending',
      googleSheetId: null,
      sheetTabs: null,
    },
  };
  const results = {};
  for (const [id, data] of Object.entries(centres)) {
    const ref = db.collection('experienceCentres').doc(id);
    const snap = await ref.get();
    if (snap.exists) {
      results[id] = { created: false };
      continue;
    }
    await ref.set({ ...data, createdAt: new Date(), createdBy: request.auth.uid });
    results[id] = { created: true };
  }
  return results;
});

// Admin-triggered "Validate & Sync Now" — called from the Settings UI when a
// centre is created/edited, or on demand.
exports.syncExperienceCentreSheet = onCall({ region: 'asia-south1', timeoutSeconds: 120 }, async (request) => {
  await assertAdmin(request.auth);
  const ecId = request.data && request.data.ecId;
  if (!ecId || typeof ecId !== 'string') {
    throw new HttpsError('invalid-argument', 'ecId (Experience Centre id) is required.');
  }
  try {
    return await syncExperienceCentre(db, ecId);
  } catch (err) {
    logger.error('syncExperienceCentreSheet failed', { ecId, error: err.message });
    throw new HttpsError('internal', `Sync failed: ${err.message}`);
  }
});

// Scheduled refresh — keeps every active, sheet-connected centre reasonably
// current without the client ever fetching Google Sheets directly. Every 2
// hours: frequent enough for daily operational use, far short of aggressive
// polling.
exports.scheduledSheetSync = onSchedule({ schedule: 'every 2 hours', region: 'asia-south1', timeoutSeconds: 300 }, async () => {
  const snap = await db.collection('experienceCentres').where('status', '==', 'active').get();
  const targets = snap.docs.filter((d) => !!d.data().googleSheetId);
  logger.info(`Scheduled sync: ${targets.length} active centre(s) with a connected sheet.`);
  for (const d of targets) {
    try {
      const result = await syncExperienceCentre(db, d.id);
      logger.info(`Synced ${d.id}`, result);
    } catch (err) {
      logger.error(`Sync failed for ${d.id}`, { error: err.message });
    }
  }
});
