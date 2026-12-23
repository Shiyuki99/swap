const express = require('express');
const os = require('os');
const path = require('path');
const rateLimit = require('express-rate-limit');
const { createStatsStore } = require('./stats-store');
const { createSessionStore } = require('./session-store');

const app = express();
const PORT = process.env.PORT || 3000;

// Vercel terminates TLS at its proxy; trust the first forwarded hop for req.ip.
app.set('trust proxy', 1);

// ============================================================================
// IN-MEMORY SESSION STORE
// ============================================================================
// Structure: Map<sessionId, { token, profile, createdAt }>
// Profile shape: { id, name, socialLinks: { instagram, twitter, discord, ... } }
const sessions = new Map();

// Auto-cleanup expired sessions every minute (5 minute TTL)
const SESSION_TTL_MS = 5 * 60 * 1000; // 5 minutes
const MAX_SESSIONS = 10000; // Safe cap for 2 vCPUs / 4 GB VPS (~10 MB max)
const sessionStore = createSessionStore({ sessions, sessionTtlMs: SESSION_TTL_MS });
const cleanupTimer = setInterval(() => {
   sessionStore.cleanupExpired().catch((error) => {
      console.error('[CLEANUP] Failed to remove expired sessions:', error);
   });
}, 60 * 1000); // Every 1 minute
cleanupTimer.unref();

function stopCleanup() {
   clearInterval(cleanupTimer);
}

// ============================================================================
// ANALYTICS & TRACKING
// ============================================================================
// On Vercel the deployment bundle is read-only; use writable /tmp as a best-effort fallback.
const statsFile = process.env.SWAP_STATS_FILE
   || (process.env.VERCEL ? path.join(os.tmpdir(), 'swap-stats.json') : path.join(__dirname, 'stats.json'));
app.locals.statsStore = createStatsStore({ filePath: statsFile });

const LATEST_APP_VERSION = '1.1.1+7'; // Defines current version

// Latest release APK (CI publishes swapapp.apk on version tags). Override with SWAP_APK_URL if needed.
const APK_DOWNLOAD_URL = process.env.SWAP_APK_URL
   || 'https://github.com/Shiyuki99/swap/releases/latest/download/swapapp.apk';

// ============================================================================
// MIDDLEWARE
// ============================================================================
app.use(express.json({ limit: '2kb' }));
app.use(express.static(path.join(__dirname, 'public'), { dotfiles: 'allow' }));

// Rate limiters (per IP)
// Session creation: stricter — max 10 per 15 minutes
const sessionCreateLimiter = rateLimit({
   windowMs: 15 * 60 * 1000,
   max: 10,
   standardHeaders: true,
   legacyHeaders: false,
   message: { error: 'Too many sessions created from this IP. Try again later.' },
});

// Page views: more relaxed — max 60 per 15 minutes
const viewLimiter = rateLimit({
   windowMs: 15 * 60 * 1000,
   max: 60,
   standardHeaders: true,
   legacyHeaders: false,
   message: { error: 'Too many requests from this IP. Try again later.' },
});

// EJS templating
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));

// ============================================================================
// PLATFORM CONFIG (mirrors mobile app's platform_config.dart)
// ============================================================================
const socialPlatforms = ['instagram', 'twitter', 'discord', 'snapchat', 'tiktok', 'github'];
const contactPlatforms = ['email', 'phone'];
const linkRequiredPlatforms = ['discord'];

function getSocialUrl(platform, username) {
   if (!username) return '';
   switch (platform) {
      case 'instagram': return `https://instagram.com/${username}`;
      case 'twitter': return `https://twitter.com/${username}`;
      case 'discord': return ''; // Can't construct URL from username alone
      case 'tiktok': return `https://tiktok.com/@${username}`;
      case 'snapchat': return `https://snapchat.com/add/${username}`;
      case 'github': return `https://github.com/${username}`;
      case 'email': return `mailto:${username}`;
      case 'phone': return `tel:${username}`;
      default: return '';
   }
}

function getIconFile(platform) {
   switch (platform) {
      case 'twitter': return 'twitter-x.svg';
      default: return `${platform}.svg`;
   }
}

// URL validation mimicking the mobile app
const platformUrlPrefixes = {
   'instagram': 'instagram.com/',
   'twitter': 'x.com/',
   'tiktok': 'tiktok.com/',
   'snapchat': 'snapchat.com/',
   'github': 'github.com/',
   'discord': 'discord.gg/',
};

function isValidUrlForPlatform(platform, url) {
   if (!url) return false;
   // Ensure it's a structural URL if it has a prefix requirement
   const prefix = platformUrlPrefixes[platform];
   if (!prefix) {
      return url.startsWith('http://') || url.startsWith('https://');
   }
   return url.includes(prefix);
}

// ============================================================================
// PROFILE VALIDATION & SANITIZATION
// ============================================================================
function validateAndSanitizeProfile(rawProfile) {
   if (!rawProfile || typeof rawProfile !== 'object' || Array.isArray(rawProfile)) {
      throw new Error('Profile must be a JSON object');
   }

   // 1. Validate ID
   const id = typeof rawProfile.id === 'string' ? rawProfile.id.trim().substring(0, 100) : '';

   // 2. Validate Name
   const name = typeof rawProfile.name === 'string' ? rawProfile.name.trim().substring(0, 50) : '';
   if (!name) {
      throw new Error('Profile must have a valid non-empty name');
   }

   // 3. Validate Profile Name (optional, default to Unknown)
   const profileName = typeof rawProfile.profileName === 'string'
      ? rawProfile.profileName.trim().substring(0, 50)
      : 'Unknown';

   // 4. Validate Social Links
   const rawSocials = rawProfile.socialLinks;
   if (!rawSocials || typeof rawSocials !== 'object' || Array.isArray(rawSocials)) {
      throw new Error('Profile must include a valid socialLinks object');
   }

   const cleanSocialLinks = {};
   let hasAnyValidSocial = false;

   // Cap the raw object to prevent memory abuse from thousands of keys
   const MAX_KEYS = 50;
   let keysProcessed = 0;

   // Only allow strings, limit lengths
   for (const [key, value] of Object.entries(rawSocials)) {
      if (keysProcessed++ > MAX_KEYS) break;

      if (typeof key === 'string' && typeof value === 'string') {
         const cleanKey = key.trim().substring(0, 30);
         const cleanValue = value.trim().substring(0, 2000); // Max URL length approx

         if (cleanKey && cleanValue) {
            // Apply strict domain validation if this is a custom uploaded "_link"
            if (cleanKey.endsWith('_link')) {
               const basePlatform = cleanKey.replace('_link', '');
               if (!isValidUrlForPlatform(basePlatform, cleanValue)) {
                  throw new Error(`Invalid link format for platform: ${basePlatform}`);
               }
            }

            cleanSocialLinks[cleanKey] = cleanValue;

            // Check if it's a "real" social entry (not a metadata key)
            if (!cleanKey.endsWith('_link') && !cleanKey.endsWith('_id')) {
               hasAnyValidSocial = true;
            }
         }
      }
   }

   if (!hasAnyValidSocial) {
      throw new Error('Profile must have at least one valid social platform entry');
   }

   return {
      id,
      name,
      profileName,
      socialLinks: cleanSocialLinks,
   };
}

async function getAuthorizedSession(sessionId, signature) {
   const session = await sessionStore.get(sessionId);

   if (!session) {
      return { status: 404, error: 'Session not found' };
   }

   if (session.token !== signature) {
      return { status: 403, error: 'Invalid token' };
   }

   return { status: 200, session };
}

function renderHtmlSessionError(res, { status }) {
   if (status === 404) {
      return res.status(404).render('error', {
         title: 'Session Not Found',
         message: 'This swap session does not exist or has expired.',
      });
   }

   return res.status(403).render('error', {
      title: 'Unauthorized',
      message: 'Invalid or missing signature token.',
   });
}

function renderJsonSessionError(res, { status, error }) {
   return res.status(status).json({ error });
}

function authorizeSession(renderError) {
   return async (req, res, next) => {
      try {
         const result = await getAuthorizedSession(req.params.sessionId, req.query.sig);

         if (result.status !== 200) {
            return renderError(res, result);
         }

         req.swapSession = result.session;
         try {
            await req.app.locals.statsStore.incrementGetSession();
         } catch (statsError) {
            console.error('[STATS] Failed to record session read:', statsError);
         }
         next();
      } catch (error) {
         console.error('[SESSION] Lookup failed:', error);
         if (renderError === renderJsonSessionError) {
            return res.status(503).json({ error: 'Session service unavailable' });
         }
         return res.status(503).render('error', {
            title: 'Service Unavailable',
            message: 'Could not load this swap session. Please try again.',
         });
      }
   };
}

// ============================================================================
// ROUTES
// ============================================================================

// GET / - Landing page
app.get('/', viewLimiter, (req, res) => {
   res.render('index');
});

// POST /api/session — Mobile app creates a session
// Body: { sessionId, token, profile }
app.post('/api/session', sessionCreateLimiter, async (req, res) => {
   const { sessionId, token, profile } = req.body;

   if (!sessionId || !token || !profile) {
      return res.status(400).json({
         error: 'Missing required fields: sessionId, token, profile'
      });
   }

   let cleanProfile;
   try {
      cleanProfile = validateAndSanitizeProfile(profile);
   } catch (error) {
      return res.status(400).json({
         error: error.message
      });
   }

   try {
      const activeCount = await sessionStore.size();
      if (activeCount >= MAX_SESSIONS) {
         return res.status(503).json({
            error: 'Server is at capacity. Try again later.'
         });
      }

      const created = await sessionStore.set(sessionId, {
         token,
         profile: cleanProfile,
         createdAt: Date.now(),
      });

      if (!created) {
         return res.status(409).json({
            error: 'Session ID already exists. Please regenerate and retry.'
         });
      }
   } catch (error) {
      console.error('[SESSION] Failed to store session:', error);
      return res.status(503).json({
         error: 'Session service unavailable. Try again later.'
      });
   }

   try {
      await req.app.locals.statsStore.incrementPostApiSession();
   } catch (statsError) {
      console.error('[STATS] Failed to record session creation:', statsError);
   }

   console.log(`[SESSION] Created: ${sessionId} for "${cleanProfile.name}"`);

   // Opportunistically sweep expired sessions on long-lived/serverless hosts.
   sessionStore.cleanupExpired().catch(() => {});

   res.status(201).json({
      success: true,
      url: `/view/${sessionId}?sig=${token}`,
   });
});

// GET /view/:sessionId — Display profile page
app.get('/view/:sessionId', viewLimiter, authorizeSession(renderHtmlSessionError), (req, res) => {
   // Build the platform data for the template
   const { profile } = req.swapSession;
   const socialLinks = profile.socialLinks || {};

   // Filter to only platforms that have data (username OR link)
   const activeSocials = socialPlatforms
      .filter(p => {
         const username = socialLinks[p];
         const link = socialLinks[`${p}_link`];
         return (username && username.length > 0) || (link && link.length > 0);
      })
      .map(p => {
         const username = socialLinks[p] || '';
         const profileLink = socialLinks[`${p}_link`] || null;
         const constructedUrl = getSocialUrl(p, username);
         return {
            platform: p,
            username: username || profileLink || '',
            url: constructedUrl || profileLink || '',
            icon: getIconFile(p),
            profileLink,
         };
      });

   const activeContacts = contactPlatforms
      .filter(p => {
         const username = socialLinks[p];
         const link = socialLinks[`${p}_link`];
         return (username && username.length > 0) || (link && link.length > 0);
      })
      .map(p => {
         const username = socialLinks[p] || '';
         const profileLink = socialLinks[`${p}_link`] || null;
         return {
            platform: p,
            username: username || profileLink || '',
            url: getSocialUrl(p, username) || profileLink || '',
            icon: getIconFile(p),
         };
      });

   res.render('session', {
      profile,
      activeSocials,
      activeContacts,
      socialPlatforms,
      contactPlatforms,
      allSocialLinks: socialLinks,
      getIconFile,
      getSocialUrl,
   });
});

// GET /api/session/:sessionId — JSON API used as the mobile fallback
app.get('/api/session/:sessionId', viewLimiter, authorizeSession(renderJsonSessionError), (req, res) => {
   const session = req.swapSession;
   res.json({
      profile: session.profile,
      createdAt: session.createdAt,
   });
});

// DELETE /api/session/:sessionId — Mobile app cancels a session
app.delete('/api/session/:sessionId', viewLimiter, async (req, res) => {
   const { sessionId } = req.params;
   const { sig } = req.query;

   try {
      const session = await sessionStore.get(sessionId);

      if (!session) {
         return res.status(404).json({ error: 'Session not found' });
      }

      if (session.token !== sig) {
         return res.status(403).json({ error: 'Invalid token' });
      }

      await sessionStore.delete(sessionId);
      console.log(`[SESSION] Cancelled: ${sessionId}`);

      res.json({ success: true });
   } catch (error) {
      console.error('[SESSION] Failed to cancel session:', error);
      return res.status(503).json({ error: 'Session service unavailable. Try again later.' });
   }
});

// GET /api/stats — View tracking data (JSON)
app.get('/api/stats', viewLimiter, async (req, res) => {
   try {
      res.json(await req.app.locals.statsStore.snapshot());
   } catch (error) {
      console.error('[STATS] Failed to read statistics:', error);
      res.status(503).json({ error: 'Statistics storage unavailable' });
   }
});

// GET /stats — View tracking data (UI)
app.get('/stats', viewLimiter, async (req, res) => {
   try {
      res.render('stats', {
         stats: await req.app.locals.statsStore.snapshot(),
      });
   } catch (error) {
      console.error('[STATS] Failed to read statistics:', error);
      res.status(503).render('error', {
         title: 'Service Unavailable',
         message: 'Could not load usage statistics. Please try again.',
      });
   }
});

// Health check
app.get('/health', async (req, res) => {
   let sessionCount;
   try {
      sessionCount = await sessionStore.size();
   } catch (error) {
      console.error('[HEALTH] Session store unavailable:', error);
      return res.status(503).json({ status: 'unavailable', error: 'Session service unavailable' });
   }
   res.json({ status: 'ok', sessions: sessionCount });
});

// GET /download/android (alias /download/apk) — redirect to the latest release APK
function redirectToApk(req, res) {
   res.redirect(302, APK_DOWNLOAD_URL);
}
app.get('/download/android', redirectToApk);
app.get('/download/apk', redirectToApk);

// ============================================================================
// APP UPDATE ENDPOINTS
// ============================================================================

/**
 * Parse a version string of the form "X.Y.Z+B" into numeric components.
 * Returns null if the format is invalid.
 */
function parseVersion(versionStr) {
   const match = versionStr.trim().match(/^(\d+)\.(\d+)\.(\d+)(?:\+(\d+))?$/);
   if (!match) return null;
   return {
      major: parseInt(match[1], 10),
      minor: parseInt(match[2], 10),
      patch: parseInt(match[3], 10),
      build: parseInt(match[4] || '0', 10),
   };
}

/**
 * Returns true if version `a` is strictly older than version `b`.
 */
function isOlderVersion(a, b) {
   if (a.major !== b.major) return a.major < b.major;
   if (a.minor !== b.minor) return a.minor < b.minor;
   if (a.patch !== b.patch) return a.patch < b.patch;
   return a.build < b.build;
}

app.get('/api/check-update', (req, res) => {
   const clientVersion = req.query.version;

   if (!clientVersion || typeof clientVersion !== 'string') {
      return res.status(400).json({ error: 'Missing or invalid version query parameter' });
   }

   const client = parseVersion(clientVersion);
   const latest = parseVersion(LATEST_APP_VERSION);

   if (!client || !latest) {
      // If we can't parse versions, fall back to equality check
      return res.json({
         updateAvailable: clientVersion !== LATEST_APP_VERSION,
         latestVersion: LATEST_APP_VERSION,
         apkUrl: APK_DOWNLOAD_URL,
      });
   }

   // Only prompt for update when the client version is strictly older
   const updateAvailable = isOlderVersion(client, latest);

   res.json({
      updateAvailable,
      latestVersion: LATEST_APP_VERSION,
      apkUrl: APK_DOWNLOAD_URL,
   });
});

// ============================================================================
// START SERVER
// ============================================================================
function startServer(port = PORT) {
   return app.listen(port, '0.0.0.0', () => {
      console.log(`\n  🔄 SWAP Web Server running at http://0.0.0.0:${port}\n`);
      console.log(`  Routes:`);
      console.log(`    POST /api/session          — Create session (from mobile app)`);
      console.log(`    GET  /view/:sessionId       — View profile page`);
      console.log(`    GET  /api/session/:sessionId — Get session data (JSON)`);
      console.log(`    GET  /api/stats            — View usage statistics`);
      console.log(`    GET  /stats                — View usage statistics page\n`);
   });
}

if (require.main === module) {
   startServer();
}

module.exports = { app, sessions, sessionStore, startServer, stopCleanup, APK_DOWNLOAD_URL };
