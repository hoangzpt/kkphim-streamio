const { addonBuilder, getRouter } = require("stremio-addon-sdk");
const { buildManifest } = require("../src/manifest");
const { catalogHandler, metaHandler, streamHandler } = require("../src/handlers");

// Refresh the manifest periodically so warm instances pick up new KKPhim genres.
const ROUTER_TTL_MS = 60 * 60 * 1000;
let routerPromise = null;
let routerExpiresAt = 0;

async function buildRouter() {
  const manifest = await buildManifest();
  const builder = new addonBuilder(manifest);

  builder.defineCatalogHandler(catalogHandler);
  builder.defineMetaHandler(metaHandler);
  builder.defineStreamHandler(streamHandler);

  return getRouter(builder.getInterface());
}

module.exports = async (req, res) => {
  try {
    if (req.url && req.url.includes("manifest.json")) {
      res.setHeader("Cache-Control", "max-age=3600, stale-while-revalidate=86400, public");
    }
    if (!routerPromise || Date.now() >= routerExpiresAt) {
      routerPromise = buildRouter();
      routerExpiresAt = Date.now() + ROUTER_TTL_MS;
    }
    const router = await routerPromise;
    router(req, res, () => {
      res.statusCode = 404;
      res.end("Not found");
    });
  } catch (err) {
    routerPromise = null; // allow retry on next request
    console.error(err);
    res.statusCode = 500;
    res.end("Addon error: " + (err && err.message));
  }
};
