const SESSION_PREFIX = 'swap/sessions/';

function sessionPathname(sessionId) {
   return `${SESSION_PREFIX}${encodeURIComponent(sessionId)}.json`;
}

class MemorySessionStore {
   constructor(sessions, sessionTtlMs) {
      this.sessions = sessions;
      this.sessionTtlMs = sessionTtlMs;
   }

   async get(sessionId) {
      const session = this.sessions.get(sessionId);
      if (!session) return null;

      if (Date.now() - session.createdAt > this.sessionTtlMs) {
         this.sessions.delete(sessionId);
         return null;
      }

      return session;
   }

   async set(sessionId, session) {
      if (this.sessions.has(sessionId)) return false;
      this.sessions.set(sessionId, session);
      return true;
   }

   async delete(sessionId) {
      return this.sessions.delete(sessionId);
   }

   async size() {
      return this.sessions.size;
   }

   async cleanupExpired(now = Date.now()) {
      for (const [id, session] of this.sessions) {
         if (now - session.createdAt > this.sessionTtlMs) {
            this.sessions.delete(id);
            console.log(`[CLEANUP] Expired session: ${id}`);
         }
      }
   }
}

class BlobSessionStore {
   constructor({ sessionTtlMs, blobClient, logger = console }) {
      this.sessionTtlMs = sessionTtlMs;
      this.blob = blobClient;
      this.logger = logger;
   }

   isExpired(session, now = Date.now()) {
      return !session || typeof session.createdAt !== 'number' || now - session.createdAt > this.sessionTtlMs;
   }

   async get(sessionId) {
      const pathname = sessionPathname(sessionId);
      let result;
      try {
         result = await this.blob.get(pathname, { access: 'private', useCache: false });
      } catch (error) {
         if (error?.name === 'BlobNotFoundError') return null;
         throw error;
      }
      if (!result || result.statusCode !== 200 || !result.stream) return null;

      try {
         const session = JSON.parse(await new Response(result.stream).text());
         if (this.isExpired(session)) {
            await this.delete(sessionId).catch(() => {});
            return null;
         }
         return session;
      } catch (error) {
         this.logger.error(`[BLOB] Invalid session data for ${sessionId}:`, error);
         await this.delete(sessionId).catch(() => {});
         return null;
      }
   }

   async set(sessionId, session) {
      const pathname = sessionPathname(sessionId);
      const existing = await this.get(sessionId);
      if (existing) return false;

      await this.blob.put(pathname, JSON.stringify(session), {
         access: 'private',
         addRandomSuffix: false,
         allowOverwrite: false,
         cacheControlMaxAge: 60,
         contentType: 'application/json',
      });
      return true;
   }

   async delete(sessionId) {
      await this.blob.del(sessionPathname(sessionId));
      return true;
   }

   async size() {
      let count = 0;
      let cursor;
      do {
         const page = await this.blob.list({ prefix: SESSION_PREFIX, limit: 1000, cursor });
         count += page.blobs.length;
         cursor = page.hasMore ? page.cursor : undefined;
      } while (cursor);
      return count;
   }

   async cleanupExpired(now = Date.now()) {
      let cursor;
      const expired = [];
      do {
         const page = await this.blob.list({ prefix: SESSION_PREFIX, limit: 1000, cursor });
         for (const blob of page.blobs) {
            if (now - new Date(blob.uploadedAt).getTime() > this.sessionTtlMs) {
               expired.push(blob.url || blob.pathname);
            }
         }
         cursor = page.hasMore ? page.cursor : undefined;
      } while (cursor);

      if (expired.length > 0) {
         await this.blob.del(expired);
         this.logger.log?.(`[CLEANUP] Expired ${expired.length} blob session(s)`);
      }
   }
}

function useBlobStore(env = process.env) {
   return Boolean(
      env.BLOB_READ_WRITE_TOKEN ||
      (env.BLOB_STORE_ID && env.VERCEL_OIDC_TOKEN)
   );
}

function createSessionStore({ sessions, sessionTtlMs, env = process.env, logger = console, blobClient }) {
   if (blobClient || useBlobStore(env)) {
      const client = blobClient || require('@vercel/blob');
      return new BlobSessionStore({ sessionTtlMs, blobClient: client, logger });
   }
   return new MemorySessionStore(sessions, sessionTtlMs);
}

module.exports = {
   MemorySessionStore,
   BlobSessionStore,
   createSessionStore,
   sessionPathname,
   SESSION_PREFIX,
};
