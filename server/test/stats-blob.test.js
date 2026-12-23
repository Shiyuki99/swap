const assert = require('node:assert/strict');
const { describe, test } = require('node:test');

const {
  BlobStatsStore,
  StatsStore,
  createStatsStore,
  BLOB_STATS_PATHNAME,
} = require('../stats-store');

function createFakeBlobClient({ failFirstPut = false } = {}) {
  const blobs = new Map();
  let version = 0;
  let failOnce = failFirstPut;

  return {
    blobs,
    async get(pathname) {
      const blob = blobs.get(pathname);
      if (!blob) return null;
      return {
        statusCode: 200,
        stream: new Response(blob.body).body,
        blob: { etag: blob.etag, pathname },
      };
    },
    async put(pathname, body, options) {
      if (failOnce) {
        failOnce = false;
        const error = new Error('precondition failed');
        error.name = 'BlobPreconditionFailedError';
        throw error;
      }
      const current = blobs.get(pathname);
      if (!options.allowOverwrite && current) {
        const error = new Error('blob already exists');
        error.name = 'BlobAlreadyExistsError';
        throw error;
      }
      if (options.ifMatch && current && options.ifMatch !== current.etag) {
        const error = new Error('precondition failed');
        error.name = 'BlobPreconditionFailedError';
        throw error;
      }
      version += 1;
      blobs.set(pathname, { body, etag: `etag-${version}` });
      return { pathname, etag: `etag-${version}` };
    },
  };
}

describe('durable Vercel Blob stats', () => {
  test('persists both counters and reads them back from the blob store', async () => {
    const client = createFakeBlobClient();
    const store = new BlobStatsStore({ blobClient: client, logger: { error() {} } });

    await store.incrementPostApiSession();
    await store.incrementGetSession();
    await store.incrementGetSession();

    assert.deepEqual(await store.snapshot(), { postApiSession: 1, getSession: 2 });
    assert.ok(client.blobs.has(BLOB_STATS_PATHNAME));

    const secondStore = new BlobStatsStore({ blobClient: client, logger: { error() {} } });
    assert.deepEqual(await secondStore.snapshot(), { postApiSession: 1, getSession: 2 });
  });

  test('retries after a conditional-write conflict without losing updates', async () => {
    const client = createFakeBlobClient({ failFirstPut: true });
    const store = new BlobStatsStore({ blobClient: client, logger: { error() {} } });

    await store.incrementPostApiSession();
    assert.deepEqual(await store.snapshot(), { postApiSession: 1, getSession: 0 });
  });

  test('serializes concurrent increments with ETag retries', async () => {
    const client = createFakeBlobClient();
    const store = new BlobStatsStore({ blobClient: client, logger: { error() {} } });

    await Promise.all(Array.from({ length: 5 }, () => store.incrementGetSession()));
    assert.deepEqual(await store.snapshot(), { postApiSession: 0, getSession: 5 });
  });

  test('factory selects Blob storage only when blob credentials are configured', () => {
    const fileStore = createStatsStore({ filePath: '/tmp/swap-stats-test.json', env: {} });
    assert.ok(fileStore instanceof StatsStore);

    const blobStore = createStatsStore({
      filePath: '/tmp/swap-stats-test.json',
      env: { BLOB_READ_WRITE_TOKEN: 'test-token' },
      blobClient: createFakeBlobClient(),
    });
    assert.ok(blobStore instanceof BlobStatsStore);
  });
});
