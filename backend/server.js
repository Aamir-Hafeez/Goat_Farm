/**
 * Express server entry point.
 */
'use strict';

const express = require('express');
const cors = require('cors');
const bodyParser = require('body-parser');
const cookieParser = require('cookie-parser');
const os = require('os');
const db = require('./db');
const authRoutes = require('./routes/auth');

const app = express();
const PORT = process.env.PORT || 3001;

// Origins used by the web app and the Android app (Capacitor serves from
// https://localhost). Set CORS_ORIGIN to a comma-separated whitelist in
// production; when it is unset any origin is allowed (useful for LAN testing).
const configuredOrigins = (process.env.CORS_ORIGIN || '')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

const allowedOrigins = new Set([
  'http://localhost:3000',
  'http://localhost',
  'https://localhost',
  'capacitor://localhost',
  ...configuredOrigins,
]);

app.use(cors({
  origin(origin, callback) {
    if (!origin || configuredOrigins.length === 0 || allowedOrigins.has(origin)) {
      return callback(null, true);
    }
    return callback(null, false);
  },
  credentials: true,
}));
app.use(bodyParser.json({ limit: '5mb' })); // goat photos are sent as resized data URLs
app.use(cookieParser());

// Liveness check. Must not be '/api/health': that path belongs to the
// Health & Vaccination routes and a handler here would shadow their list endpoint.
app.get('/api/ping', (req, res) => res.json({ status: 'ok' }));

// All other routes live on this router, which is populated once the DB is ready.
const api = express.Router();
let ready = null;

function start() {
  if (!ready) {
    ready = db.init().then(() => {
      // WhatsApp support was removed: drop its leftover settings so they no longer show in Settings.
      if (db.get("SELECT key FROM farm_settings WHERE key LIKE 'whatsapp\\_%' ESCAPE '\\' LIMIT 1")) {
        db.run("DELETE FROM farm_settings WHERE key LIKE 'whatsapp\\_%' ESCAPE '\\'");
        db.save();
      }

      // Auth
      api.use('/api/auth', authRoutes);

      // Core domain routes
      api.use('/api/goats', require('./routes/goats'));
      api.use('/api/breeding', require('./routes/breeding'));
      api.use('/api/pregnancy', require('./routes/pregnancy'));
      api.use('/api/deliveries', require('./routes/deliveries'));
      api.use('/api/kiddings', require('./routes/kiddings'));
      api.use('/api/health', require('./routes/health'));
      api.use('/api/finance', require('./routes/finance'));
      api.use('/api/feeding', require('./routes/feeding'));
      api.use('/api/calendar', require('./routes/calendar'));
      api.use('/api/users', require('./routes/users'));
      api.use('/api/reports', require('./routes/reports'));
      api.use('/api/settings', require('./routes/settings'));
      api.use('/api/breeds', require('./routes/breeds'));
      api.use('/api/analytics', require('./routes/analytics'));
      api.use('/api/genealogy', require('./routes/genealogy'));
      api.use('/api/uploads', require('./routes/uploads'));
    });
    ready.catch(() => { ready = null; }); // allow a retry on the next request
  }
  return ready;
}

app.use(async (req, res, next) => {
  try {
    await start();
    if (db.SERVERLESS) {
      // Pick up writes made by other instances, and make sure this request's
      // writes reach Turso before the response is released (the instance may
      // be frozen right after).
      await db.sync();
      const end = res.end;
      res.end = function patchedEnd(...args) {
        db.flush().then(() => end.apply(res, args), () => end.apply(res, args));
        return res;
      };
    }
    next();
  } catch (err) {
    next(err);
  }
});
app.use(api);

app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  console.error('Request failed', err);
  if (res.headersSent) return next(err);
  res.status(500).json({ status: 'error', message: 'Internal server error' });
});

// Run directly (`node server.js`): listen. On Vercel the app is imported by api/index.js.
if (require.main === module) {
  start().then(() => {
    app.listen(PORT, '0.0.0.0', () => {
      console.log(`Backend API running on port ${PORT}`);
      console.log(`  Web:   http://localhost:${PORT}/api`);

      const interfaces = os.networkInterfaces();
      Object.entries(interfaces).forEach(([name, addresses]) => {
        (addresses || [])
          .filter((net) => net.family === 'IPv4' && !net.internal)
          .forEach((net) => {
            console.log(`  Phone (${name}): http://${net.address}:${PORT}/api`);
          });
      });
    });
  }).catch((err) => {
    console.error('Failed to initialize DB', err);
    process.exit(1);
  });
}

module.exports = app;
