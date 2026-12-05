/**
 * Server entry point.
 * Builds and configures the Express application: no-store cache headers, CORS for the
 * local Vite dev server, JSON/body parsing, request observability, health/root
 * endpoints, the /api router, and error handlers. Finally connects to MongoDB,
 * schedules auction cron jobs, and starts listening.
 */
import express from 'express';
import cors from 'cors';
import morgan from 'morgan';
import 'express-async-errors';

import { connectDb, getDbDiagnostics } from './config/db.js';
import { config } from './config/env.js';
import routes from './routes/index.js';
import { errorHandler, notFound } from './middlewares/error.js';
import { scheduleAuctionCron } from './services/cron.js';
import { attachRequestContext } from './utils/observability.js';

// Origins the local frontend can run on. CLIENT_URL overrides this when set.
const defaultDevOrigins = [
  'http://localhost:3000',
  'http://127.0.0.1:3000',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
];

const app = express();

// Behind a reverse proxy, TRUST_PROXY makes req.ip (used by the rate limiters and
// audit logs) reflect the real client instead of the proxy. Left unset, Express
// ignores X-Forwarded-For entirely so a direct caller cannot spoof its address.
if (config.trustProxy !== false) {
  app.set('trust proxy', config.trustProxy);
}

// Disable etags to avoid 304 responses confusing the SPA clients and pollers
app.disable('etag');

// Prevent API responses from being cached so axios never receives 304
app.use((req, res, next) => {
  if (req.path.startsWith('/api')) {
    res.set('Cache-Control', 'no-store');
  }
  next();
});

/* ------------------  CORS ------------------ */

const allowedOrigins = config.clientUrls.length > 0 ? config.clientUrls : defaultDevOrigins;

// Requests with no Origin header (curl, health checks) are allowed through:
// a browser always sends one, so this only affects non-browser callers.
const corsOptions = {
  origin: (origin, callback) => {
    if (!origin || allowedOrigins.includes(origin)) return callback(null, true);
    console.error(`CORS: blocked origin ${origin} (allowed: ${allowedOrigins.join(', ')})`);
    return callback(new Error('Not allowed by CORS'));
  },
  credentials: true,
};

console.log(`CORS allowed origins: ${allowedOrigins.join(', ')}`);

app.use(cors(corsOptions));
// Increase body size limit to allow base64 images from the uploader
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));
app.use(attachRequestContext);
app.use(morgan('dev'));

/* ------------------  API ------------------ */

app.get('/', (_req, res) => {
  res.status(200).json({
    name: 'market-auction-api',
    docs: 'API base: /api',
    health: '/health',
  });
});

app.get('/health', async (_req, res) => {
  try {
    const diagnostics = await getDbDiagnostics();
    res.status(200).json({
      ok: true,
      database: 'connected',
      dbName: diagnostics.dbName,
    });
  } catch (err) {
    res.status(503).json({
      ok: false,
      database: 'disconnected',
      error: err.message,
    });
  }
});

app.use('/api', routes);

/* ------------------  Errors ------------------ */
app.use(notFound);
app.use(errorHandler);

/* ------------------  Start server ------------------ */
connectDb().then(() => {
  scheduleAuctionCron();
  app.listen(config.port, () => {
    console.log(`Server running on http://localhost:${config.port}`);
  });
});
