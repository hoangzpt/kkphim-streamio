const fetch = require("node-fetch");
const { BoundedCache } = require("./cache");

const BASE = "https://archive.org";
const ID_PREFIX = "archive:";
const CATALOG_ID = "internet-archive-movies";
const PAGE_SIZE = 24;
const IDENTIFIER = /^[a-z0-9_][a-z0-9_.-]{0,99}$/i;
const LICENSE = /^https?:\/\/creativecommons\.org\/publicdomain\/(mark|zero)\/1\.0\/?$/i;
const LICENSE_QUERY = ["http", "https"].flatMap((scheme) =>
  ["mark", "zero"].flatMap((kind) => {
    const url = `${scheme}://creativecommons.org/publicdomain/${kind}/1.0`;
    return [`licenseurl:"${url}/"`, `licenseurl:"${url}"`];
  })
).join(" OR ");
const cache = new BoundedCache(200, 5 * 60 * 1000);

function hasPublicLicense(value) {
  const licenses = Array.isArray(value) ? value : [value];
  return licenses.length > 0 && licenses.every((url) => LICENSE.test(url));
}

async function getJson(url) {
  const cached = cache.get(url);
  if (cached !== undefined) return cached;
  const response = await fetch(url, { timeout: 6500 });
  if (!response.ok) throw new Error(`Internet Archive HTTP ${response.status}`);
  const data = await response.json();
  if (data.error) throw new Error("Internet Archive returned an API error");
  cache.set(url, data);
  return data;
}

function toMeta(item) {
  const { identifier, title, year, date, description } = item;
  const releaseYear = String(year || date || "").match(/^\d{4}/)?.[0];
  const summary = Array.isArray(description) ? description.join(" ") : description;
  return {
    id: ID_PREFIX + identifier,
    type: "movie",
    name: title || identifier,
    poster: `${BASE}/services/img/${identifier}`,
    releaseInfo: releaseYear,
    description: summary ? String(summary).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim() : undefined,
  };
}

async function catalog({ type, extra = {} }) {
  if (type !== "movie") return { metas: [] };
  const skip = Number(extra.skip);
  const page = Number.isSafeInteger(skip) && skip >= 0 ? Math.floor(skip / PAGE_SIZE) + 1 : 1;
  const search = typeof extra.search === "string" ? extra.search.trim().slice(0, 150) : "";
  const phrase = search.replace(/["\\]/g, "\\$&");
  const query = [
    "mediatype:movies",
    "(collection:feature_films OR collection:short_films OR collection:documentary)",
    `(${LICENSE_QUERY})`,
  ];
  if (phrase) query.push(`title:"${phrase}"`);
  const params = new URLSearchParams({
    q: query.join(" AND "),
    rows: String(PAGE_SIZE),
    page: String(page),
    output: "json",
  });
  for (const field of ["identifier", "title", "year", "date", "licenseurl"]) params.append("fl[]", field);
  params.append("sort[]", "downloads desc");
  params.append("sort[]", "identifier asc");

  const result = await getJson(`${BASE}/advancedsearch.php?${params}`);
  const docs = result.response?.docs || [];
  return {
    metas: docs
      .filter((item) => typeof item.identifier === "string" && IDENTIFIER.test(item.identifier) && hasPublicLicense(item.licenseurl))
      .map(toMeta),
    cacheMaxAge: 300,
  };
}

async function getItem(id) {
  const identifier = id.slice(ID_PREFIX.length);
  if (!IDENTIFIER.test(identifier)) return null;
  const data = await getJson(`${BASE}/metadata/${identifier}`);
  const metadata = data.metadata;
  if (!metadata || metadata.identifier !== identifier || metadata.mediatype !== "movies" ||
      !hasPublicLicense(metadata.licenseurl) || data.is_dark === true || metadata["access-restricted-item"] === "true" ||
      metadata["access-restricted-item"] === true) {
    return null;
  }
  return data;
}

async function meta({ id }) {
  const item = await getItem(id);
  return { meta: item ? toMeta(item.metadata) : null, cacheMaxAge: 300 };
}

async function stream({ type, id }) {
  if (type !== "movie") return { streams: [] };
  const item = await getItem(id);
  if (!item) return { streams: [] };

  const files = (item.files || []).filter((file) =>
    typeof file.name === "string" && /\.mp4$/i.test(file.name) &&
    file.private !== "true" && file.private !== true &&
    !file.name.split("/").some((part) => !part || part === "." || part === "..")
  );
  // Prefer an MP4 uploaded by the source. Use an MP4 derivative when needed.
  const selected = new Map();
  for (const file of files) {
    const source = file.original || file.name;
    if (!selected.has(source) || file.source === "original") selected.set(source, file);
  }
  const identifier = item.metadata.identifier;
  return {
    streams: [...selected.values()].map((file) => ({
      name: "Internet Archive",
      description: file.title || file.name,
      url: `${BASE}/download/${identifier}/${file.name.split("/").map(encodeURIComponent).join("/")}`,
    })),
    cacheMaxAge: 300,
  };
}

module.exports = { CATALOG_ID, ID_PREFIX, catalog, meta, stream };
