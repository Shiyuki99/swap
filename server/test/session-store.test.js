const assert = require('node:assert/strict');
const { describe, test } = require('node:test');

const {
  BlobSessionStore,
  MemorySessionStore,
  createSessionStore,
  sessionPathname,
} = require('../session-store');

function createFakeBlobClient() {
  const blobs = new Map();
  return {
    blobs,
    async put(pathname, body, options) {
      if (blobs.has(pathname) && !options.allowOverwrite) {
        throw new Error('blob already exists');
      }
      blobs.set(pathname, { body, uploadedAt: new Date() });
      return { pathname, url: `https://blob.example/${pathname}` };
    },
    async get(pathname) {
      const blob = blobs.get(pathname);
      if (!blob) return null;
      return {
        statusCode: 200,
        stream: new Response(blob.body).body,
      };
    },
    async del(pathnames) {
      for (const value of Array.isArray(pathnames) ? pathnames : [pathnames]) {
        const pathname = value.startsWith('https://blob.example/')
          ? value.slice('https://blob.example/'.length)
          : value;
        blobs.delete(pathname);
      }
    },
    async list({ prefix }) {
      return {
        blobs: [...blobs.entries()]
          .filter(([pathname]) => pathname.startsWith(prefix))
          .map(([pathname, blob]) => ({
            pathname,
            url: `https://blob.example/${pathname}`,
            uploadedAt: blob.uploadedAt,
          })),
        hasMore: false,
      };
    },
  };
}

describe('session stores', () => {
  test('memory store rejects duplicate sessions and expires old sessions', async () => {
    const map = new Map();
    const store = new MemorySessionStore(map, 1000);
    const session = { token: 't', profile: {}, createdAt: Date.now() };

    assert.equal(await store.set('a', session), true);
    assert.equal(await store.set('a', session), false);
    assert.equal(await store.get('a'), session);
    assert.equal(await store.size(), 1);

    await store.cleanupExpired(Date.now() + 2000);
    assert.equal(await store.get('a'), null);
  });

  test('blob store persists, rejects duplicates, deletes, and cleans expired sessions', async () => {
    const client = createFakeBlobClient();
    const store = new BlobSessionStore({ sessionTtlMs: 1000, blobClient: client });
    const fresh = { token: 'fresh', profile: { name: 'Fresh' }, createdAt: Date.now() };

    assert.equal(await store.set('fresh', fresh), true);
    assert.deepEqual(await store.get('fresh'), fresh);
    assert.equal(await store.set('fresh', fresh), false);
    assert.equal(await store.size(), 1);

    const stale = { token: 'old', profile: { name: 'Old' }, createdAt: Date.now() - 5000 };
    client.blobs.set(sessionPathname('old'), {
      body: JSON.stringify(stale),
      uploadedAt: new Date(Date.now() - 5000),
    });
    assert.equal(await store.get('old'), null);
    assert.equal(client.blobs.has(sessionPathname('old')), false);

    await store.delete('fresh');
    assert.equal(await store.get('fresh'), null);
  });

  test('createSessionStore selects blob storage only when configured', () => {
    const memory = createSessionStore({ sessions: new Map(), sessionTtlMs: 1000, env: {} });
    assert.ok(memory instanceof MemorySessionStore);

    const client = createFakeBlobClient();
    const blob = createSessionStore({
      sessions: new Map(),
      sessionTtlMs: 1000,
      env: { BLOB_READ_WRITE_TOKEN: 'test-token' },
      blobClient: client,
    });
    assert.ok(blob instanceof BlobSessionStore);
  });
});
