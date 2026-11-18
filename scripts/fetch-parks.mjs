#!/usr/bin/env node
/**
 * Fetch the City of West Linn park list into src/data/parks-city.json.
 *
 * Source: https://westlinnoregon.gov/parksites, whose map embeds every park as
 * a feature (name, link, amenity tags, and a WGS84 point). Each park's own page
 * supplies its street address. Free, public, no key.
 *
 * A handful of parks carry no point on the City map. For those we geocode the
 * City-listed street address with the US Census geocoder, and fall back to an
 * OpenStreetMap name search. `coordSource` records which one each park used.
 *
 * This file holds only what the City publishes. Our own summaries and notes
 * live in src/data/parks.json (hand-written, never overwritten by this script).
 *
 * Coordinates are stored as [lng, lat] (GeoJSON), matching
 * neighborhood-boundaries.json.
 *
 * Usage: node scripts/fetch-parks.mjs
 */

import { writeFileSync, renameSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = resolve(ROOT, "src/data/parks-city.json");

const CITY = "https://westlinnoregon.gov";
const LIST_URL = `${CITY}/parksites`;
const CENSUS = "https://geocoding.geo.census.gov/geocoder/locations/onelineaddress";
const NOMINATIM = "https://nominatim.openstreetmap.org/search";
const UA = "LewisRealtorsSiteBuild/1.0";

// West Linn sits inside this box; anything outside it is a bad point.
const BOUNDS = { minLng: -122.72, maxLng: -122.58, minLat: 45.32, maxLat: 45.41 };
// The City lists about thirty sites. Far fewer means the page changed shape,
// and we refuse to overwrite good data with a partial scrape.
const MIN_PARKS = 25;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// &amp; goes last so "&amp;lt;" decodes once, to "&lt;", not twice.
const decode = (s) =>
  s
    .replace(/&#0?39;|&rsquo;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");

const stripTags = (s) => decode(s.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();

async function getText(url) {
  const res = await fetch(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.text();
}

/** Walk the Drupal settings blob for the first array of map features. */
function findFeatures(node) {
  if (Array.isArray(node)) {
    for (const v of node) {
      const hit = findFeatures(v);
      if (hit) return hit;
    }
    return null;
  }
  if (node && typeof node === "object") {
    if (Array.isArray(node.features) && node.features[0] && "wkt" in node.features[0]) return node.features;
    for (const v of Object.values(node)) {
      const hit = findFeatures(v);
      if (hit) return hit;
    }
  }
  return null;
}

function parseList(html) {
  const m = html.match(/jQuery\.extend\(Drupal\.settings,\s*(\{[\s\S]*?\})\);\s*\/\/--><!\]\]>/);
  if (!m) throw new Error("Could not find the map settings on the City park list.");
  const features = findFeatures(JSON.parse(m[1]));
  if (!features) throw new Error("The City park list has no map features.");

  const parks = new Map(); // the map layer is listed twice; key by path
  for (const f of features) {
    const a = f.attributes ?? {};
    const path = (a.title_rendered ?? "").match(/href="([^"]+)"/)?.[1];
    if (!path || !a.title || parks.has(path)) continue;
    const pt = (f.wkt || "").match(/POINT \(([-\d.]+) ([-\d.]+)\)/);
    const coord = pt ? [Number(pt[1]), Number(pt[2])] : null;
    const good = coord && inBounds(coord);
    parks.set(path, {
      name: decode(a.title),
      cityUrl: `${CITY}${path}`,
      amenities: (a.field_park_amenities_rendered ?? "").split(/<br\s*\/?>/).map(stripTags).filter(Boolean),
      coord: good ? coord : null,
      coordSource: good ? "City of West Linn park map" : null,
    });
  }
  return [...parks.values()];
}

/** Street address from the park page's location field, or null. */
function parseAddress(html) {
  const street = html.match(/class="street-address"[^>]*>([\s\S]*?)<\/div>/);
  if (!street) return null;
  const line = stripTags(street[1]);
  return /\d/.test(line) ? line : null; // "Rosepark Drive" alone is not an address
}

function inBounds([lng, lat]) {
  return lng >= BOUNDS.minLng && lng <= BOUNDS.maxLng && lat >= BOUNDS.minLat && lat <= BOUNDS.maxLat;
}

/** A geocoder being down should fall through to the next one, not end the run. */
async function attempt(fn) {
  try {
    return await fn();
  } catch (err) {
    console.warn(`  geocoder skipped: ${err.message}`);
    return null;
  }
}

async function censusGeocode(street) {
  const q = new URLSearchParams({
    address: `${street}, West Linn, OR 97068`,
    benchmark: "Public_AR_Current",
    format: "json",
  });
  const d = JSON.parse(await getText(`${CENSUS}?${q}`));
  const c = d.result?.addressMatches?.[0]?.coordinates;
  return c ? [c.x, c.y] : null;
}

async function osmGeocode(name) {
  const q = new URLSearchParams({ q: `${name}, West Linn, Oregon`, format: "json", limit: "1" });
  const d = JSON.parse(await getText(`${NOMINATIM}?${q}`));
  return d[0] ? [Number(d[0].lon), Number(d[0].lat)] : null;
}

// "Bernert Landing (Boat Ramp)" -> bernert-landing-boat-ramp,
// "The White Oak Savanna" -> white-oak-savanna.
const slugify = (name) =>
  name
    .toLowerCase()
    .replace(/^the\s+/, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

async function main() {
  const parks = parseList(await getText(LIST_URL));

  for (const p of parks) {
    await sleep(250); // be polite to the City's server
    p.address = parseAddress(await getText(p.cityUrl));

    if (!p.coord && p.address) {
      const c = await attempt(() => censusGeocode(p.address));
      if (c && inBounds(c)) {
        p.coord = c;
        p.coordSource = "US Census geocoder, from the City-listed address";
      }
    }
    if (!p.coord) {
      await sleep(1000); // Nominatim allows one request per second
      const c = await attempt(() => osmGeocode(p.name));
      if (c && inBounds(c)) {
        p.coord = c;
        p.coordSource = "OpenStreetMap name search";
      }
    }
    if (p.coord) p.coord = p.coord.map((n) => Number(n.toFixed(6)));
    p.slug = slugify(p.name);
  }

  if (parks.length < MIN_PARKS) throw new Error(`Only ${parks.length} parks found; expected at least ${MIN_PARKS}. Nothing written.`);
  const missing = parks.filter((p) => !p.coord).map((p) => p.name);
  if (missing.length) throw new Error(`No coordinates for: ${missing.join("; ")}`);
  const slugs = new Set(parks.map((p) => p.slug));
  if (slugs.size !== parks.length) throw new Error("Two parks produced the same slug.");

  const payload = {
    fetchedAt: new Date().toISOString(),
    source: "City of West Linn Parks and Recreation",
    sourceUrl: LIST_URL,
    coordinateOrder: "[lng, lat] (GeoJSON)",
    count: parks.length,
    parks: parks
      .sort((a, b) => a.slug.localeCompare(b.slug))
      .map(({ slug, name, cityUrl, address, coord, coordSource, amenities }) => ({
        slug, name, cityUrl, address, coord, coordSource, amenities,
      })),
  };

  const tmp = `${OUT}.tmp`;
  writeFileSync(tmp, JSON.stringify(payload, null, 2) + "\n");
  renameSync(tmp, OUT);

  console.log(`Wrote ${payload.count} parks -> ${OUT}`);
  for (const p of payload.parks) {
    console.log(`  ${p.slug.padEnd(26)} ${String(p.amenities.length).padStart(2)} amenities  ${p.coordSource}`);
  }
}

main().catch((err) => { console.error(`FAILED: ${err.message}`); process.exit(1); });
