// src/middleware/authorize.js
//
// Authorization helpers for the Bands feature.
//
// - requireSystemAdmin: gates on the token `role` only. It is band-independent
//   and does NOT require bandScope to have run (Req 3.4, 3.5, 11.5).
// - requireBandAdmin: authorizes a system_administrator (band-independent
//   override, Req 8.5, 11.5) OR a caller whose current band membership is
//   admin (`req.currentBandIsAdmin === true`, set by bandScope, Req 4.1, 4.2,
//   4.4). It must run AFTER bandScope.

function requireSystemAdmin(req, res, next) {
  if (req.tokenClaims?.role === 'system_administrator') return next();
  return res.status(403).json({
    error: { code: 'FORBIDDEN', message: 'System administrator role required' },
  });
}

function requireBandAdmin(req, res, next) {
  const isSysAdmin = req.tokenClaims?.role === 'system_administrator';
  if (isSysAdmin) return next(); // sysadmin overrides, band-independent
  if (req.currentBandIsAdmin === true) return next(); // set by bandScope
  return res.status(403).json({
    error: { code: 'FORBIDDEN', message: 'Band administrator required for the current band' },
  });
}

// For cross-band operations (e.g. copying songs between bands) where bandScope,
// which resolves a single band from X-Band-Id, does not apply. Pure check on the
// token claims: a system administrator administers every band; anyone else only
// the bands where their `bands[]` entry has isAdmin === true.
function administersBand(req, bandId) {
  if (req.tokenClaims?.role === 'system_administrator') return true;
  const bands = req.tokenClaims?.bands || [];
  return bands.some((b) => b.id === String(bandId) && b.isAdmin === true);
}

module.exports = { requireSystemAdmin, requireBandAdmin, administersBand };
