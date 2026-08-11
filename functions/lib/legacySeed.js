// One-time migration data only — mirrors the EC_CONFIG object that used to
// live in index.html. Used exclusively by bootstrapLegacyUser to let the 3
// pre-existing accounts self-provision their Firestore role doc on first
// login under the new model. Not consulted anywhere else; new users are
// created by an admin via Settings, not added here.
const LEGACY_SEED = {
  'sanju.gupta@aisglass.com': { role: 'admin', ecs: ['delhi', 'bangalore'], name: 'Sanju Gupta' },
  'rajath.m@aisglass.com': { role: 'manager', ecs: ['bangalore'], name: 'Rajath M' },
  'chikimiki.ahmed@aisglass.com': { role: 'manager', ecs: ['delhi'], name: 'Chikimiki Ahmed' },
};

module.exports = { LEGACY_SEED };
