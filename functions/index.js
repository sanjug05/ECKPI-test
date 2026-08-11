const crypto = require('crypto');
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

// ── Invite-link provisioning (Phase 11) ──────────────────────────────
// Admin generates a one-time link scoped to one email + one Experience
// Centre. Anyone can open the link and see which centre/role it's for
// (ec_invites/{token} is a public get-by-token, same pattern already
// proven in Partner Connect's own invites/{token} collection — the token
// itself is the secret, a high-entropy random string, not the read rule).
// Actually granting access happens only here, server-side, gated on the
// signed-in Google account's email matching the invite's target email —
// never a client-side check, so a leaked link is still useless to anyone
// but the person it was generated for.
exports.createEcInvite = onCall({ region: 'asia-south1' }, async (request) => {
  await assertAdmin(request.auth);
  const { email, ecId, role } = request.data || {};
  if (!email || !ecId) {
    throw new HttpsError('invalid-argument', 'email and ecId are required.');
  }
  const targetEmail = String(email).trim().toLowerCase();
  const grantedRole = role === 'admin' ? 'admin' : 'manager';

  const ecSnap = await db.collection('experienceCentres').doc(ecId).get();
  if (!ecSnap.exists) throw new HttpsError('not-found', 'Experience Centre not found.');

  const token = crypto.randomBytes(24).toString('base64url');
  await db.collection('ec_invites').doc(token).set({
    targetEmail,
    ecId,
    ecName: ecSnap.data().name || ecId,
    role: grantedRole,
    status: 'pending',
    createdBy: request.auth.uid,
    createdAt: new Date(),
  });
  return { token };
});

exports.consumeEcInvite = onCall({ region: 'asia-south1' }, async (request) => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in required.');
  const token = request.data && request.data.token;
  if (!token) throw new HttpsError('invalid-argument', 'token is required.');

  const ref = db.collection('ec_invites').doc(token);
  const snap = await ref.get();
  if (!snap.exists) throw new HttpsError('not-found', 'This invite link is invalid or has been removed.');
  const invite = snap.data();
  if (invite.status === 'consumed') {
    throw new HttpsError('failed-precondition', 'This invite has already been used. Ask an Admin for a new link if you still need access.');
  }

  const signedInEmail = (request.auth.token.email || '').toLowerCase();
  if (signedInEmail !== invite.targetEmail) {
    throw new HttpsError('permission-denied', `This invite is for ${invite.targetEmail} — please sign in with that Google account instead.`);
  }

  const uid = request.auth.uid;
  const userRef = db.collection('users').doc(uid);
  const userSnap = await userRef.get();
  const existing = userSnap.exists ? userSnap.data() : null;
  const mergedEcIds = existing && Array.isArray(existing.ecIds) && !existing.ecIds.includes(invite.ecId)
    ? [...existing.ecIds, invite.ecId]
    : (existing ? existing.ecIds || [invite.ecId] : [invite.ecId]);

  await userRef.set({
    email: signedInEmail,
    name: (existing && existing.name) || request.auth.token.name || signedInEmail.split('@')[0],
    // Never downgrades an existing admin — an invite only ever adds access.
    role: existing && existing.role === 'admin' ? 'admin' : invite.role,
    ecIds: mergedEcIds,
    updatedAt: new Date(),
    ...(existing ? {} : { createdAt: new Date() }),
  }, { merge: true });

  await ref.update({ status: 'consumed', consumedAt: new Date(), consumedBy: uid });

  return { ecId: invite.ecId, ecName: invite.ecName, role: invite.role };
});
