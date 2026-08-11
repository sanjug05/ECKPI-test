const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { logger } = require('firebase-functions');

const { syncExperienceCentre } = require('./lib/sync');

initializeApp();
const db = getFirestore();

async function assertAdmin(auth) {
  if (!auth) throw new HttpsError('unauthenticated', 'Sign in required.');
  const userDoc = await db.collection('users').doc(auth.uid).get();
  if (!userDoc.exists || userDoc.data().role !== 'admin') {
    throw new HttpsError('permission-denied', 'Admin role required.');
  }
}

// Admin-triggered "Validate & Sync Now" — called from the Settings UI when a
// centre is created/edited, or on demand.
exports.syncExperienceCentreSheet = onCall({ region: 'asia-south1', timeoutSeconds: 120 }, async (request) => {
  await assertAdmin(request.auth);
  const ec = request.data && request.data.ec;
  if (!ec || typeof ec !== 'string') {
    throw new HttpsError('invalid-argument', 'ec (Experience Centre id) is required.');
  }
  try {
    return await syncExperienceCentre(db, ec);
  } catch (err) {
    logger.error('syncExperienceCentreSheet failed', { ec, error: err.message });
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
