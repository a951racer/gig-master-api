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

// Read endpoints of the cross-band copy-songs router. None need X-Band-Id.

const PASSWORD = 'password123';
let seq = 0;

async function makeUser(extra = {}) {
  seq += 1;
  const passwordHash = await authService.hashPassword(PASSWORD);
  return User.create({ email: `cs-reads-${seq}@example.com`, passwordHash, ...extra });
}

async function tokenFor(userId) {
  const user = await User.findById(userId).populate('bands.band', 'name');
  return authService.generateAccessToken(user);
}

// Creates a band owned by `owner` (who becomes its administrator).
async function makeBand(name, owner) {
  const band = await Band.create({ name, administrator: owner._id });
  await membershipService.setAdministrator(band._id, owner._id);
  return band;
}

const get = (path, token) => {
  const req = request(app).get(path);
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

describe('GET /copy-songs/bands', () => {
  it('returns every band, sorted by name, for a system administrator', async () => {
    const owner = await makeUser();
    await makeBand('Charlie', owner);
    await makeBand('Alpha', owner);
    await makeBand('Bravo', owner);
    const sysAdmin = await makeUser({ role: 'system_administrator' });

    const res = await get('/copy-songs/bands', await tokenFor(sysAdmin._id));
    expect(res.status).toBe(200);
    expect(res.body.map((b) => b.name)).toEqual(['Alpha', 'Bravo', 'Charlie']);
    expect(Object.keys(res.body[0]).sort()).toEqual(['_id', 'name']);
  });

  it('returns only administered bands, not ones the user is a plain member of', async () => {
    const owner = await makeUser();
    const a = await makeBand('A Band', owner);
    const b = await makeBand('B Band', owner);
    const c = await makeBand('C Band', owner);
    const user = await makeUser();
    await membershipService.addMember(a._id, user._id, { isAdmin: true });
    await membershipService.addMember(b._id, user._id, { isAdmin: true });
    await membershipService.addMember(c._id, user._id, { isAdmin: false });

    const res = await get('/copy-songs/bands', await tokenFor(user._id));
    expect(res.status).toBe(200);
    expect(res.body.map((x) => x._id)).toEqual([a._id.toString(), b._id.toString()]);
  });

  it('returns an empty list for a user who administers nothing', async () => {
    const owner = await makeUser();
    const c = await makeBand('C Band', owner);
    const user = await makeUser();
    await membershipService.addMember(c._id, user._id, { isAdmin: false });

    const res = await get('/copy-songs/bands', await tokenFor(user._id));
    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });

  it('returns 401 without a token', async () => {
    const res = await get('/copy-songs/bands');
    expect(res.status).toBe(401);
  });
});

describe('GET /copy-songs/bands/:bandId/songs', () => {
  async function seed() {
    const owner = await makeUser();
    const band = await makeBand('Songs Band', owner);
    const other = await makeBand('Other Band', owner);
    const genre = await Genre.create({ band: band._id, name: 'Rock', slug: 'rock' });
    const charted = await Song.create({
      band: band._id, title: 'Has Chart', artist: 'A', genre: genre._id,
    });
    const uncharted = await Song.create({ band: band._id, title: 'No Chart', artist: 'B' });
    await Chart.create({ song: charted._id, body: '[1] [4] [5]' });
    const foreign = await Song.create({ band: other._id, title: 'Foreign', artist: 'Z' });
    return { owner, band, other, charted, uncharted, foreign };
  }

  it('returns songs with populated genre and hasChart for a band administrator', async () => {
    const { owner, band, charted, uncharted, foreign } = await seed();

    const res = await get(`/copy-songs/bands/${band._id}/songs`, await tokenFor(owner._id));
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(2);

    const byId = Object.fromEntries(res.body.map((s) => [s._id, s]));
    expect(byId[charted._id.toString()].hasChart).toBe(true);
    expect(byId[charted._id.toString()].genre).toMatchObject({ name: 'Rock', slug: 'rock' });
    expect(byId[uncharted._id.toString()].hasChart).toBe(false);
    expect(byId[foreign._id.toString()]).toBeUndefined();
  });

  it('returns 403 for a user who is only a member of the band', async () => {
    const { band } = await seed();
    const member = await makeUser();
    await membershipService.addMember(band._id, member._id, { isAdmin: false });

    const res = await get(`/copy-songs/bands/${band._id}/songs`, await tokenFor(member._id));
    expect(res.status).toBe(403);
  });

  it('returns 403 for a user who is not in the band', async () => {
    const { band } = await seed();
    const outsider = await makeUser();

    const res = await get(`/copy-songs/bands/${band._id}/songs`, await tokenFor(outsider._id));
    expect(res.status).toBe(403);
  });

  it('lets a system administrator read any band', async () => {
    const { band } = await seed();
    const sysAdmin = await makeUser({ role: 'system_administrator' });

    const res = await get(`/copy-songs/bands/${band._id}/songs`, await tokenFor(sysAdmin._id));
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(2);
  });

  it('returns 401 without a token', async () => {
    const { band } = await seed();
    const res = await get(`/copy-songs/bands/${band._id}/songs`);
    expect(res.status).toBe(401);
  });
});

describe('GET /copy-songs/bands/:bandId/setlists', () => {
  async function seed() {
    const owner = await makeUser();
    const band = await makeBand('Sets Band', owner);
    const s1 = await Song.create({ band: band._id, title: 'One', artist: 'A' });
    const s2 = await Song.create({ band: band._id, title: 'Two', artist: 'B' });
    await Playlist.create({
      band: band._id,
      name: 'Set A',
      songs: [{ song: s1._id, playedKey: 'A' }, { song: s2._id, playedKey: '' }],
    });
    return { owner, band, s1, s2 };
  }

  it('returns setlists with unpopulated song ids for a band administrator', async () => {
    const { owner, band, s1, s2 } = await seed();

    const res = await get(`/copy-songs/bands/${band._id}/setlists`, await tokenFor(owner._id));
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].name).toBe('Set A');
    expect(res.body[0].songs.map((e) => e.song)).toEqual([s1._id.toString(), s2._id.toString()]);
  });

  it('returns 403 for a band the caller does not administer', async () => {
    const { band } = await seed();
    const member = await makeUser();
    await membershipService.addMember(band._id, member._id, { isAdmin: false });
    const outsider = await makeUser();

    const asMember = await get(`/copy-songs/bands/${band._id}/setlists`, await tokenFor(member._id));
    const asOutsider = await get(`/copy-songs/bands/${band._id}/setlists`, await tokenFor(outsider._id));
    expect(asMember.status).toBe(403);
    expect(asOutsider.status).toBe(403);
  });

  it('lets a system administrator read any band', async () => {
    const { band } = await seed();
    const sysAdmin = await makeUser({ role: 'system_administrator' });

    const res = await get(`/copy-songs/bands/${band._id}/setlists`, await tokenFor(sysAdmin._id));
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
  });
});

describe('authorization before existence', () => {
  it('returns 403 to a non-admin for a nonexistent but well-formed band id', async () => {
    const user = await makeUser();
    const token = await tokenFor(user._id);
    const missing = new mongoose.Types.ObjectId();

    const songs = await get(`/copy-songs/bands/${missing}/songs`, token);
    const setlists = await get(`/copy-songs/bands/${missing}/setlists`, token);
    expect(songs.status).toBe(403);
    expect(setlists.status).toBe(403);
  });
});
