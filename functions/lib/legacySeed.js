// Bootstrap allowlist for accounts created directly in Firebase Auth
// (Console) rather than through the invite-link flow (planned, not yet
// built — see index.html Settings). Consulted once per account, on first
// login, by bootstrapLegacyUser; after that the role lives in Firestore
// users/{uid} and this list is irrelevant to that account.
const LEGACY_SEED = {
  // Sanju's existing Partner Connect admin login, reused here — same
  // person, same project, separate users/{uid} doc from Partner Connect's
  // own admins/{uid} (different collection, no conflict).
  'sanjumanager88@gmail.com': { role: 'admin', ecs: ['delhi', 'bangalore'], name: 'Sanju Gupta' },
  'sanju.gupta@aisglass.com': { role: 'admin', ecs: ['delhi', 'bangalore'], name: 'Sanju Gupta' },
  'rajath.m@aisglass.com': { role: 'manager', ecs: ['bangalore'], name: 'Rajath M' },
  'pooja.chaudhary@aisglass.com': { role: 'manager', ecs: ['delhi'], name: 'Pooja Chaudhary' },
};

module.exports = { LEGACY_SEED };
