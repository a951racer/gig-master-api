const express = require('express');
const cors = require('cors');
const cookieParser = require('cookie-parser');

const authRouter = require('./routes/auth');
const genresRouter = require('./routes/genres');
const songsRouter = require('./routes/songs');
const playlistsRouter = require('./routes/playlists');
const gigsRouter = require('./routes/gigs');
const bandsRouter = require('./routes/bands');
const invitesRouter = require('./routes/invites');
const adminRouter = require('./routes/admin');
const copySongsRouter = require('./routes/copySongs');
const errorHandler = require('./middleware/errorHandler');

const app = express();

// Log CORS configuration on startup
console.log('CORS Configuration:');
console.log('  FRONTEND_URL:', process.env.FRONTEND_URL || 'http://localhost:5173');
console.log('  NODE_ENV:', process.env.NODE_ENV);

app.use(cors({
  origin: process.env.FRONTEND_URL || 'http://localhost:5173',
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Band-Id'],
}));

app.use(express.json());
app.use(cookieParser());

app.get('/health', (req, res) => {
  res.json({ status: 'ok' });
});

app.get('/favicon.ico', (req, res) => {
  res.status(204).end();
});

app.use('/auth', authRouter);
app.use('/genres', genresRouter);
app.use('/songs', songsRouter);
app.use('/playlists', playlistsRouter);
app.use('/gigs', gigsRouter);
app.use('/bands', bandsRouter);
app.use('/invites', invitesRouter);
app.use('/admin', adminRouter);
app.use('/copy-songs', copySongsRouter);

app.use(errorHandler);

module.exports = app;
