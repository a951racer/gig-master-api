const request = require('supertest');
const mongoose = require('mongoose');

const app = require('../app');
const User = require('../models/User');
const Band = require('../models/Band');
const Song = require('../models/Song');
const Chart = require('../models/Chart');
const Playlist = require('../models/Playlist');
const Genre = require('../models/Genre');
const authService = require('../services/authService');
const membershipService = require('../services/membershipService');

// POST /copy-songs. Does not need X-Band-Id.

const PASSWORD = 'password123';
let seq = 0;

async function makeUser(extra = {}) {
  seq += 1;
  const passwordHash = await authService.hashPassword(PASSWORD);
  return User.create({ email: `cs-copy-${seq}@example.com`, passwordHash, ...extra });
}

async function tokenFor(userId) {
  const user = await User.findById(userId).populate('bands.band', 'name');
  return authService.generateAccessToken(user);
}

async function makeBand(name, owner) {
  const band = await Band.create({ name, administrator: owner._id });
  await membershipService.setAdministrator(band._id, owner._id);
  return band;
}

const post = (body, token) => {
  const req = request(app).post('/copy-songs').send(body);
  return token ? req.set('Authorization', `Bearer ${token}`) : req;
};

beforeAll(async () => {
  await mongoose.connect(process.env.MONGODB_URI);
  await Promise.all([
    User.syncIndexes(), Band.syncIndexes(), Song.syncIndexes(),
    Chart.syncIndexes(), Playlist.syncIndexes(), Genre.syncIndexes(),
  ]);
});
afterAll(async () => { await mongoose.disconnect(); });
afterEach(async () => {
  await Promise.all([
    User.deleteMany({}), Band.deleteMany({}), Song.deleteMany({}),
    Chart.deleteMany({}), Playlist.deleteMany({}), Genre.deleteMany({}),
  ]);
});

// Two bands, both administered by `admin`.
async function seed() {
  const admin = await makeUser();
  const a = await makeBand('Band A', admin);
  const b = await makeBand('Band B', admin);
  const token = await tokenFor(admin._id);
  return { admin, a, b, token };
}

const ids = (...docs) => docs.map((d) => d._id.toString());

describe('POST /copy-songs: copying', () => {
  it('copies songs into the target band preserving fields, leaving the source untouched', async () => {
    const { a, b, token } = await seed();
    const s1 = await Song.create({
      band: a._id, title: 'One', artist: 'Artist1', originalKey: 'G', tags: ['x', 'y'],
    });
    const s2 = await Song.create({
      band: a._id, title: 'Two', artist: 'Artist2', originalKey: 'Am', tags: [],
    });

    const res = await post({
      sourceBandId: a._id.toString(), targetBandId: b._id.toString(), songIds: ids(s1, s2),
    }, token);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ copied: 2, skipped: 0 });

    const copies = await Song.find({ band: b._id }).sort({ title: 1 });
    expect(copies).toHaveLength(2);
    expect(copies.map((s) => [s.title, s.artist, s.originalKey, [...s.tags]])).toEqual([
      ['One', 'Artist1', 'G', ['x', 'y']],
      ['Two', 'Artist2', 'Am', []],
    ]);
    expect(copies.map((s) => s._id.toString())).not.toContain(s1._id.toString());

    const source = await Song.find({ band: a._id }).sort({ title: 1 });
    expect(source).toHaveLength(2);
    expect(source[0].title).toBe('One');
    expect([...source[0].tags]).toEqual(['x', 'y']);
    expect(source[1].originalKey).toBe('Am');
  });

  it('creates a missing genre (name and slug) in the target band', async () => {
    const { a, b, token } = await seed();
    const g = await Genre.create({ band: a._id, name: 'Blues Rock', slug: 'blues-rock' });
    const s = await Song.create({ band: a._id, title: 'T', artist: 'A', genre: g._id });

    const res = await post({
      sourceBandId: a._id.toString(), targetBandId: b._id.toString(), songIds: ids(s),
    }, token);
    expect(res.body).toEqual({ copied: 1, skipped: 0 });

    const targetGenres = await Genre.find({ band: b._id });
    expect(targetGenres).toHaveLength(1);
    expect(targetGenres[0].name).toBe('Blues Rock');
    expect(targetGenres[0].slug).toBeTruthy();
    const copy = await Song.findOne({ band: b._id });
    expect(copy.genre.toString()).toBe(targetGenres[0]._id.toString());
    // source genre untouched
    expect(await Genre.countDocuments({ band: a._id })).toBe(1);
  });

  it('reuses a target genre whose name differs only by case', async () => {
    const { a, b, token } = await seed();
    const src = await Genre.create({ band: a._id, name: 'Rock', slug: 'rock' });
    const existing = await Genre.create({ band: b._id, name: 'rock', slug: 'rock' });
    const s = await Song.create({ band: a._id, title: 'T', artist: 'A', genre: src._id });

    const res = await post({
      sourceBandId: a._id.toString(), targetBandId: b._id.toString(), songIds: ids(s),
    }, token);
    expect(res.body).toEqual({ copied: 1, skipped: 0 });

    const targetGenres = await Genre.find({ band: b._id });
    expect(targetGenres).toHaveLength(1);
    const copy = await Song.findOne({ band: b._id });
    expect(copy.genre.toString()).toBe(existing._id.toString());
  });

  it('gives genre null to a song without a genre, and shares one genre between songs', async () => {
    const { a, b, token } = await seed();
    const g = await Genre.create({ band: a._id, name: 'Jazz', slug: 'jazz' });
    const s1 = await Song.create({ band: a._id, title: 'J1', artist: 'A', genre: g._id });
    const s2 = await Song.create({ band: a._id, title: 'J2', artist: 'A', genre: g._id });
    const s3 = await Song.create({ band: a._id, title: 'None', artist: 'A' });

    const res = await post({
      sourceBandId: a._id.toString(), targetBandId: b._id.toString(), songIds: ids(s1, s2, s3),
    }, token);
    expect(res.body).toEqual({ copied: 3, skipped: 0 });

    const targetGenres = await Genre.find({ band: b._id });
    expect(targetGenres).toHaveLength(1);
    const j1 = await Song.findOne({ band: b._id, title: 'J1' });
    const j2 = await Song.findOne({ band: b._id, title: 'J2' });
    const none = await Song.findOne({ band: b._id, title: 'None' });
    expect(j1.genre.toString()).toBe(targetGenres[0]._id.toString());
    expect(j2.genre.toString()).toBe(targetGenres[0]._id.toString());
    expect(none.genre).toBeNull();
  });

  it('copies a chart (body and formatting) for a charted song and none for an uncharted one', async () => {
    const { a, b, token } = await seed();
    const charted = await Song.create({ band: a._id, title: 'Charted', artist: 'A' });
    const plain = await Song.create({ band: a._id, title: 'Plain', artist: 'A' });
    const srcChart = await Chart.create({
      song: charted._id,
      body: '[G] hello [C] world',
      formatting: { font: 'serif', size: 14, chordColor: 'red', columns: 2 },
    });

    const res = await post({
      sourceBandId: a._id.toString(), targetBandId: b._id.toString(), songIds: ids(charted, plain),
    }, token);
    expect(res.body).toEqual({ copied: 2, skipped: 0 });

    const newCharted = await Song.findOne({ band: b._id, title: 'Charted' });
    const newPlain = await Song.findOne({ band: b._id, title: 'Plain' });
    const newCharts = await Chart.find({ song: newCharted._id });
    expect(newCharts).toHaveLength(1);
    expect(newCharts[0].body).toBe('[G] hello [C] world');
    expect(newCharts[0].formatting.toObject()).toMatchObject({
      font: 'serif', size: 14, chordColor: 'red', columns: 2,
    });
    expect(await Chart.countDocuments({ song: newPlain._id })).toBe(0);

    // total charts: source + exactly one copy
    expect(await Chart.countDocuments({})).toBe(2);
    const stillSource = await Chart.findById(srcChart._id);
    expect(stillSource.song.toString()).toBe(charted._id.toString());
    expect(stillSource.body).toBe('[G] hello [C] world');
    expect(stillSource.formatting.font).toBe('serif');
    expect(stillSource.formatting.columns).toBe(2);
  });

  it('does not check for duplicates in the target band', async () => {
    const { a, b, token } = await seed();
    const s = await Song.create({ band: a._id, title: 'Same', artist: 'Same Artist' });
    await Song.create({ band: b._id, title: 'Same', artist: 'Same Artist' });

    const res = await post({
      sourceBandId: a._id.toString(), targetBandId: b._id.toString(), songIds: ids(s),
    }, token);
    expect(res.body).toEqual({ copied: 1, skipped: 0 });
    expect(await Song.countDocuments({ band: b._id, title: 'Same', artist: 'Same Artist' })).toBe(2);
  });
});

describe('POST /copy-songs: skipped ids', () => {
  it('skips an id belonging to another band and a malformed id', async () => {
    const { admin, a, b, token } = await seed();
    const c = await makeBand('Band C', admin);
    const mine = await Song.create({ band: a._id, title: 'Mine', artist: 'A' });
    const foreign = await Song.create({ band: c._id, title: 'Foreign', artist: 'A' });

    const res = await post({
      sourceBandId: a._id.toString(),
      targetBandId: b._id.toString(),
      songIds: [mine._id.toString(), foreign._id.toString(), 'not-an-id'],
    }, token);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ copied: 1, skipped: 2 });
    const copies = await Song.find({ band: b._id });
    expect(copies.map((s) => s.title)).toEqual(['Mine']);
  });

  it('counts a single foreign id as skipped: 1', async () => {
    const { admin, a, b, token } = await seed();
    const c = await makeBand('Band C', admin);
    const foreign = await Song.create({ band: c._id, title: 'Foreign', artist: 'A' });

    const res = await post({
      sourceBandId: a._id.toString(), targetBandId: b._id.toString(), songIds: ids(foreign),
    }, token);
    expect(res.body).toEqual({ copied: 0, skipped: 1 });
    expect(await Song.countDocuments({ band: b._id })).toBe(0);
  });

  it('returns copied 0 / skipped 0 for an empty songIds and creates nothing', async () => {
    const { a, b, token } = await seed();
    await Song.create({ band: a._id, title: 'S', artist: 'A' });

    const res = await post({
      sourceBandId: a._id.toString(), targetBandId: b._id.toString(), songIds: [],
    }, token);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ copied: 0, skipped: 0 });
    expect(await Song.countDocuments({ band: b._id })).toBe(0);
    expect(await Genre.countDocuments({ band: b._id })).toBe(0);
    expect(await Chart.countDocuments({})).toBe(0);
  });
});

describe('POST /copy-songs: validation', () => {
  it('returns 422 when source equals target', async () => {
    const { a, token } = await seed();
    const res = await post({
      sourceBandId: a._id.toString(), targetBandId: a._id.toString(), songIds: [],
    }, token);
    expect(res.status).toBe(422);
  });

  it('returns 422 when targetBandId is missing', async () => {
    const { a, token } = await seed();
    const res = await post({ sourceBandId: a._id.toString(), songIds: [] }, token);
    expect(res.status).toBe(422);
  });

  it('returns 422 when songIds is not an array', async () => {
    const { a, b, token } = await seed();
    const res = await post({
      sourceBandId: a._id.toString(), targetBandId: b._id.toString(), songIds: 'nope',
    }, token);
    expect(res.status).toBe(422);
  });

  it('returns 404 for a well-formed nonexistent band when caller is a system administrator', async () => {
    const { a } = await seed();
    const sysAdmin = await makeUser({ role: 'system_administrator' });
    const res = await post({
      sourceBandId: a._id.toString(),
      targetBandId: new mongoose.Types.ObjectId().toString(),
      songIds: [],
    }, await tokenFor(sysAdmin._id));
    expect(res.status).toBe(404);
  });
});

describe('POST /copy-songs: authorization matrix', () => {
  async function seedBands() {
    const owner = await makeUser();
    const a = await makeBand('Band A', owner);
    const b = await makeBand('Band B', owner);
    const genre = await Genre.create({ band: a._id, name: 'Rock', slug: 'rock' });
    const song = await Song.create({ band: a._id, title: 'S', artist: 'A', genre: genre._id });
    await Chart.create({ song: song._id, body: 'body' });
    return { owner, a, b, song };
  }

  const body = (a, b, song) => ({
    sourceBandId: a._id.toString(), targetBandId: b._id.toString(), songIds: ids(song),
  });

  async function expectNothingCreated(b) {
    expect(await Song.countDocuments({ band: b._id })).toBe(0);
    expect(await Genre.countDocuments({ band: b._id })).toBe(0);
    expect(await Chart.countDocuments({})).toBe(1); // only the source chart
  }

  async function userWith(a, b, aAdmin, bAdmin) {
    const u = await makeUser();
    await membershipService.addMember(a._id, u._id, { isAdmin: aAdmin });
    await membershipService.addMember(b._id, u._id, { isAdmin: bAdmin });
    return tokenFor(u._id);
  }

  it('lets a system administrator copy between bands they are not a member of', async () => {
    const { a, b, song } = await seedBands();
    const sysAdmin = await makeUser({ role: 'system_administrator' });
    const res = await post(body(a, b, song), await tokenFor(sysAdmin._id));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ copied: 1, skipped: 0 });
    expect(await Song.countDocuments({ band: b._id })).toBe(1);
  });

  it('lets an admin of both bands copy', async () => {
    const { a, b, song } = await seedBands();
    const res = await post(body(a, b, song), await userWith(a, b, true, true));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ copied: 1, skipped: 0 });
  });

  it('returns 403 for an admin of the source only', async () => {
    const { a, b, song } = await seedBands();
    const res = await post(body(a, b, song), await userWith(a, b, true, false));
    expect(res.status).toBe(403);
    await expectNothingCreated(b);
  });

  it('returns 403 for an admin of the target only', async () => {
    const { a, b, song } = await seedBands();
    const res = await post(body(a, b, song), await userWith(a, b, false, true));
    expect(res.status).toBe(403);
    await expectNothingCreated(b);
  });

  it('returns 403 for a plain member of both bands', async () => {
    const { a, b, song } = await seedBands();
    const res = await post(body(a, b, song), await userWith(a, b, false, false));
    expect(res.status).toBe(403);
    await expectNothingCreated(b);
  });

  it('returns 401 without a token', async () => {
    const { a, b, song } = await seedBands();
    const res = await post(body(a, b, song));
    expect(res.status).toBe(401);
    await expectNothingCreated(b);
  });
});
