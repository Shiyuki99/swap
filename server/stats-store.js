const fs = require('node:fs');
const path = require('node:path');

const EMPTY_STATS = Object.freeze({ postApiSession: 0, getSession: 0 });
const BLOB_STATS_PATHNAME = 'swap/stats.json';

function asCounter(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

function loadStats(filePath, { readFileSync = fs.readFileSync, logger = console } = {}) {
  try {
    const stored = JSON.parse(readFileSync(filePath, 'utf8'));
    return {
      postApiSession: asCounter(stored.postApiSession ?? stored.totalSessionsCreated),
      getSession: asCounter(stored.getSession),
    };
  } catch (error) {
    if (error.code !== 'ENOENT') logger.error(`Error loading ${filePath}:`, error);
    return { ...EMPTY_STATS };
  }
}

class StatsStore {
  constructor(filePath, { fileSystem = fs.promises, logger = console } = {}) {
    this.filePath = filePath;
    this.temporaryPath = `${filePath}.${process.pid}.tmp`;
    this.fileSystem = fileSystem;
    this.logger = logger;
    this.stats = loadStats(filePath, { logger });
    this.pendingWrite = Promise.resolve();
  }

  incrementPostApiSession() {
    this.increment('postApiSession');
  }

  incrementGetSession() {
    this.increment('getSession');
  }

  increment(counter) {
    if (this.stats[counter] === Number.MAX_SAFE_INTEGER) {
      throw new RangeError(`${counter} cannot exceed Number.MAX_SAFE_INTEGER`);
    }

    this.stats[counter] += 1;
    this.queueSave();
  }

  queueSave() {
    const snapshot = `${JSON.stringify(this.stats, null, 2)}\n`;
    this.pendingWrite = this.pendingWrite
      .then(async () => {
        await this.fileSystem.mkdir(path.dirname(this.filePath), { recursive: true });
        await this.fileSystem.writeFile(this.temporaryPath, snapshot, 'utf8');
        await this.fileSystem.rename(this.temporaryPath, this.filePath);
      })
      .catch((error) => this.logger.error(`Error saving ${this.filePath}:`, error));
  }

  async flush() {
    await this.pendingWrite;
  }

  snapshot() {
    return { ...this.stats };
  }
}

class BlobStatsStore {
  constructor({ blobClient, pathname = BLOB_STATS_PATHNAME, logger = console, maxAttempts = 8 } = {}) {
    this.blob = blobClient;
    this.pathname = pathname;
    this.logger = logger;
    this.maxAttempts = maxAttempts;
  }

  async read() {
    let result;
    try {
      result = await this.blob.get(this.pathname, { access: 'private', useCache: false });
    } catch (error) {
      if (error?.name === 'BlobNotFoundError') {
        return { stats: { ...EMPTY_STATS }, etag: null };
      }
      throw error;
    }
    if (!result || result.statusCode !== 200 || !result.stream) {
      return { stats: { ...EMPTY_STATS }, etag: result?.blob?.etag ?? null };
    }

    try {
      const stored = JSON.parse(await new Response(result.stream).text());
      return {
        stats: {
          postApiSession: asCounter(stored.postApiSession ?? stored.totalSessionsCreated),
          getSession: asCounter(stored.getSession),
        },
        etag: result.blob?.etag ?? null,
      };
    } catch (error) {
      this.logger.error(`Error parsing ${this.pathname}:`, error);
      return { stats: { ...EMPTY_STATS }, etag: result.blob?.etag ?? null };
    }
  }

  async incrementPostApiSession() {
    await this.increment('postApiSession');
  }

  async incrementGetSession() {
    await this.increment('getSession');
  }

  async increment(counter) {
    for (let attempt = 1; attempt <= this.maxAttempts; attempt += 1) {
      const { stats, etag } = await this.read();
      if (stats[counter] === Number.MAX_SAFE_INTEGER) {
        throw new RangeError(`${counter} cannot exceed Number.MAX_SAFE_INTEGER`);
      }
      stats[counter] += 1;

      try {
        await this.blob.put(this.pathname, `${JSON.stringify(stats, null, 2)}\n`, {
          access: 'private',
          addRandomSuffix: false,
          allowOverwrite: true,
          cacheControlMaxAge: 60,
          contentType: 'application/json',
          ...(etag ? { ifMatch: etag } : { allowOverwrite: false }),
        });
        return;
      } catch (error) {
        const conflict = error?.name === 'BlobPreconditionFailedError'
          || /already exists|precondition|conflict/i.test(error?.message || '');
        if (!conflict || attempt === this.maxAttempts) throw error;
        await new Promise((resolve) => setTimeout(resolve, 20 * attempt));
      }
    }
  }

  async flush() {}

  async snapshot() {
    return (await this.read()).stats;
  }
}

function useBlobStore(env = process.env) {
  return Boolean(
    env.BLOB_READ_WRITE_TOKEN ||
    (env.BLOB_STORE_ID && env.VERCEL_OIDC_TOKEN)
  );
}

function createStatsStore({ filePath, env = process.env, logger = console, blobClient } = {}) {
  if (blobClient || useBlobStore(env)) {
    const client = blobClient || require('@vercel/blob');
    return new BlobStatsStore({ blobClient: client, logger });
  }
  return new StatsStore(filePath, { logger });
}

module.exports = { StatsStore, BlobStatsStore, createStatsStore, loadStats, BLOB_STATS_PATHNAME };
