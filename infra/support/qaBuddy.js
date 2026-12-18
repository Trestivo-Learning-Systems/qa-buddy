// Azure Functions v4 entry point, packaged beside the existing CommonJS intake functions.
const { app } = require('@azure/functions');
const { ManagedIdentityCredential } = require('@azure/identity');
const { BlobServiceClient } = require('@azure/storage-blob');

let storage;
function blobStore() {
  const service = new BlobServiceClient(
    process.env.AzureWebJobsStorage__blobServiceUri,
    new ManagedIdentityCredential(),
  );
  const container = service.getContainerClient('qa-buddy-support');
  const blob = (name) => container.getBlockBlobClient(name + '.json');
  return {
    async read(key) {
      try {
        const result = await blob(key).download();
        const data = [];
        for await (const part of result.readableStreamBody) data.push(part);
        return { value: JSON.parse(Buffer.concat(data).toString('utf8')), etag: result.etag };
      } catch (error) {
        if (error.statusCode === 404) return { value: null };
        throw error;
      }
    },
    async put(key, value, etag) {
      try {
        const bytes = Buffer.from(JSON.stringify(value));
        await blob(key).upload(bytes, bytes.length, {
          conditions: etag ? { ifMatch: etag } : { ifNoneMatch: '*' },
        });
        return true;
      } catch (error) {
        if (error.statusCode === 412 || error.code === 'BlobAlreadyExists') return false;
        throw error;
      }
    },
    async remove(key) {
      await blob(key).deleteIfExists();
    },
  };
}
app.http('qa-buddy-support', {
  methods: ['GET', 'POST'],
  authLevel: 'anonymous',
  route: 'qa-buddy/{operation}',
  async handler(req) {
    const reply = (status, jsonBody = {}) => ({ status, jsonBody, headers: { 'Cache-Control': 'no-store' } });
    const authorization = req.headers.get('authorization');
    if (!/^Bearer \S{24,512}$/.test(authorization)) return reply(401);
    if (Number(req.headers.get('content-length')) > 1500000) return reply(413);
    try {
      storage ??= blobStore();
      const { createRelay } = await import('../qa-buddy/relay.mjs');
      const config = (await storage.read('access')).value;
      const relay = createRelay({
        store: storage,
        clientHash: config.clientHash,
        reviewHash: config.reviewHash,
      });
      let body = {};
      if (req.method === 'POST') {
        if (!/^application\/json\b/i.test(req.headers.get('content-type'))) return reply(415);
        const raw = await req.text();
        if (Buffer.byteLength(raw) > 1500000) return reply(413);
        try {
          body = JSON.parse(raw);
        } catch {
          return reply(400);
        }
      }
      const result = await relay({
        method: req.method,
        path: '/' + req.params.operation + new URL(req.url).search,
        authorization,
        body,
      });
      return reply(result.status, result.body);
    } catch {
      return reply(503);
    }
  },
});
