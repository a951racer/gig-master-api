// src/routes/copySongs.js
//
// Cross-band "copy songs" router. Authenticated only: it deliberately uses
// neither requireSystemAdmin nor bandScope, because it spans bands and must not
// need an X-Band-Id header. Each handler authorizes against the token's band
// memberships via administersBand().
const express = require('express');
const Band = require('../models/Band');
const Song = require('../models/Song');
const Playlist = require('../models/Playlist');
const Genre = require('../models/Genre');
const Chart = require('../models/Chart');
const { generateSlug, escapeRegex } = require('../utils/genreHelpers');
const authenticate = require('../middleware/authenticate');
const { administersBand } = require('../middleware/authorize');
const { chartedSongIdSet } = require('../services/chartPresence');

const router = express.Router();

router.use(authenticate);

const OBJECT_ID_RE = /^[0-9a-fA-F]{24}$/;

function forbidden(res) {
  return res.status(403).json({
    error: { code: 'FORBIDDEN', message: 'You do not administer that band' },
  });
}

// Authorize first (non-admins get 403 whether or not the band exists), then
// reject a malformed id with 404 rather than letting a CastError become a 500.
// Returns true when the response has been sent.
function rejectBand(req, res) {
  const { bandId } = req.params;
  if (!administersBand(req, bandId)) {
    forbidden(res);
    return true;
  }
  if (!OBJECT_ID_RE.test(bandId)) {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Band not found' } });
    return true;
  }
  return false;
}

// GET /copy-songs/bands — bands the caller may copy from/to
router.get('/bands', async (req, res, next) => {
  try {
    let filter = {};
    if (req.tokenClaims?.role !== 'system_administrator') {
      const ids = (req.tokenClaims?.bands || [])
        .filter((b) => b.isAdmin === true && OBJECT_ID_RE.test(String(b.id)))
        .map((b) => b.id);
      filter = { _id: { $in: ids } };
    }
    const bands = await Band.find(filter, { name: 1 }).sort({ name: 1 });
    res.json(bands.map((b) => ({ _id: b._id, name: b.name })));
  } catch (err) {
    next(err);
  }
});

// GET /copy-songs/bands/:bandId/songs
router.get('/bands/:bandId/songs', async (req, res, next) => {
  try {
    if (rejectBand(req, res)) return;
    const songs = await Song.find({ band: req.params.bandId }).populate('genre', '_id name slug');
    const charted = await chartedSongIdSet(songs.map((sg) => sg._id));
    res.json(songs.map((sg) => ({
      ...sg.toObject(),
      hasChart: charted.has(String(sg._id)),
    })));
  } catch (err) {
    next(err);
  }
});

// GET /copy-songs/bands/:bandId/setlists — songs[].song stays an unpopulated id
router.get('/bands/:bandId/setlists', async (req, res, next) => {
  try {
    if (rejectBand(req, res)) return;
    const setlists = await Playlist.find(
      { band: req.params.bandId },
      { _id: 1, name: 1, songs: 1 },
    ).sort({ name: 1 }).lean();
    res.json(setlists);
  } catch (err) {
    next(err);
  }
});

// Find or create a genre in the target band (case-insensitive name match).
// Returns the genre _id, or null if it could not be resolved.
async function resolveGenre(name, targetBandId) {
  const trimmed = name.trim();
  const existing = await Genre.findOne({
    band: targetBandId,
    name: { $regex: new RegExp('^' + escapeRegex(trimmed) + '$', 'i') },
  });
  if (existing) return existing._id;
  try {
    const created = await Genre.create({ name: trimmed, slug: generateSlug(trimmed), band: targetBandId });
    return created._id;
  } catch (err) {
    // e.g. slug collision with a differently-named genre; reuse it if present
    const bySlug = await Genre.findOne({ band: targetBandId, slug: generateSlug(trimmed) });
    return bySlug ? bySlug._id : null;
  }
}

// POST /copy-songs — copy songs (and their charts) from one band to another
router.post('/', async (req, res, next) => {
  try {
    const { sourceBandId, targetBandId, songIds } = req.body || {};

    const fields = {};
    if (!sourceBandId || typeof sourceBandId !== 'string') fields.sourceBandId = 'Source band is required';
    if (!targetBandId || typeof targetBandId !== 'string') fields.targetBandId = 'Target band is required';
    if (!Array.isArray(songIds)) fields.songIds = 'songIds must be an array';
    if (!fields.sourceBandId && !fields.targetBandId && sourceBandId === targetBandId) {
      fields.targetBandId = 'Source and target bands must be different';
    }
    if (Object.keys(fields).length > 0) {
      const err = new Error('Validation failed');
      err.status = 422;
      err.code = 'VALIDATION_ERROR';
      err.fields = fields;
      return next(err);
    }

    if (!administersBand(req, sourceBandId) || !administersBand(req, targetBandId)) {
      return forbidden(res);
    }

    const notFound = () =>
      res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Band not found' } });
    if (!OBJECT_ID_RE.test(sourceBandId) || !OBJECT_ID_RE.test(targetBandId)) return notFound();
    const [sourceBand, targetBand] = await Promise.all([
      Band.findById(sourceBandId),
      Band.findById(targetBandId),
    ]);
    if (!sourceBand || !targetBand) return notFound();

    const validIds = songIds.filter((id) => typeof id === 'string' && OBJECT_ID_RE.test(id));
    const sourceSongs = validIds.length
      ? await Song.find({ _id: { $in: validIds }, band: sourceBandId }).populate('genre')
      : [];
    let skipped = songIds.length - sourceSongs.length;

    // Resolve each distinct genre name once
    const genreCache = new Map(); // lowercase name -> target genre id | null
    for (const song of sourceSongs) {
      const name = song.genre && song.genre.name;
      if (!name) continue;
      const key = name.trim().toLowerCase();
      if (!genreCache.has(key)) {
        genreCache.set(key, await resolveGenre(name, targetBandId));
      }
    }

    // Create songs, tracking source id -> new song id
    const idMap = new Map();
    for (const song of sourceSongs) {
      try {
        const key = song.genre && song.genre.name ? song.genre.name.trim().toLowerCase() : null;
        const created = await Song.create({
          band: targetBandId,
          title: song.title,
          artist: song.artist,
          originalKey: song.originalKey,
          tags: [...(song.tags || [])],
          genre: (key && genreCache.get(key)) || null,
        });
        idMap.set(String(song._id), created._id);
      } catch (err) {
        skipped += 1;
      }
    }

    // Copy charts in one batch
    if (idMap.size > 0) {
      const charts = await Chart.find({ song: { $in: [...idMap.keys()] } });
      const docs = charts
        .filter((c) => idMap.has(String(c.song)))
        .map((c) => ({
          song: idMap.get(String(c.song)),
          body: c.body,
          formatting: c.formatting ? { ...c.formatting.toObject() } : undefined,
        }));
      if (docs.length > 0) await Chart.insertMany(docs);
    }

    res.json({ copied: idMap.size, skipped });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
