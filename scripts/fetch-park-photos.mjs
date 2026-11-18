// Stages the City of West Linn's own park photos, PENDING PERMISSION.
//
//   node scripts/fetch-park-photos.mjs             fetch what is missing
//   node scripts/fetch-park-photos.mjs --refresh   re-read every City page too
//
// For every park in src/data/parks-city.json this reads the City's park page,
// finds the photos attached to it, and saves the full-size originals to
// reference/park-photos-city/<slug>/, with a manifest.json recording where each
// one came from and the City's own caption.
//
// These are the City's photos, not ours. The folder is git-ignored (the repo is
// public) and nothing in the site build reads it. A photo moves into
// public/assets/parks/ only after the City says yes in writing.
//
// The City's robots.txt asks for 15 seconds between requests; DELAY honors it.
// Safe to stop and re-run: the manifest is merged, never rebuilt, and a park
// whose photos are all on disk is not fetched again.
import { readFile, writeFile, mkdir, rename, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "reference", "park-photos-city");
const MANIFEST = path.join(OUT, "manifest.json");
const UA = "LewisRealtorsSiteBuild/1.0";
const DELAY = 15000;
const HOST = "westlinnoregon.gov";
const REFRESH = process.argv.includes("--refresh");
const today = new Date().toISOString().slice(0, 10);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let last = 0;
/** One request at a time, DELAY apart, measured from the end of the previous download. */
async function polite(url, read) {
  const wait = last + DELAY - Date.now();
  if (wait > 0) await sleep(wait);
  try {
    const res = await fetch(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(120000) });
    if (!res.ok) {
      await res.body?.cancel();
      throw new Error(`HTTP ${res.status}`);
    }
    return await read(res);
  } finally {
    last = Date.now();
  }
}

const decode = (s) =>
  s.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
const attr = (tag, name) => {
  const m = tag.match(new RegExp(`(?:^|\\s)${name}=(?:"([^"]*)"|'([^']*)')`));
  return m ? decode(m[1] ?? m[2]).trim() : "";
};

/** Photos attached to a City park page, in page order. `lead` marks the City's main photo. */
function photosIn(html) {
  const byUrl = new Map();
  for (const tag of html.match(/<img\b[^>]*>/g) ?? []) {
    let url;
    try { url = new URL(attr(tag, "src"), `https://${HOST}/`); } catch { continue; }
    if (url.hostname !== HOST || !url.pathname.includes("/imageattachments/")) continue;
    // /sites/default/files/styles/<style>/public/imageattachments/... is a resized
    // copy; dropping the style segment gives the original upload.
    const original = `https://${HOST}${url.pathname.replace(/\/styles\/[^/]+\/public\//, "/")}`;
    const lead = /full_node_primary/.test(url.pathname);
    const seen = byUrl.get(original);
    if (seen) { seen.lead ||= lead; continue; }
    byUrl.set(original, { url: original, caption: attr(tag, "title") || attr(tag, "alt"), lead });
  }
  return [...byUrl.values()];
}

/** A plain file name for a photo URL, unique within `used` (the names taken in this park). */
function fileNameFor(url, used) {
  let base = path.posix.basename(new URL(url).pathname);
  try { base = decodeURIComponent(base); } catch { /* a stray % in the City's name: keep it raw */ }
  base = base.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^\.+/, "");
  if (!base || base === "_") base = "photo.jpg";
  const ext = path.extname(base);
  const stem = base.slice(0, base.length - ext.length);
  let name = base;
  // Compare case-insensitively so the folder also works on a Mac's default disk.
  for (let n = 2; used.has(name.toLowerCase()); n++) name = `${stem}-${n}${ext}`;
  used.add(name.toLowerCase());
  return name;
}

const onDisk = (p) => stat(p).then((s) => s.isFile() && s.size > 0, () => false);

async function saveManifest(manifest) {
  const tmp = `${MANIFEST}.part`;
  await writeFile(tmp, JSON.stringify(manifest, null, 2) + "\n");
  await rename(tmp, MANIFEST);
}

const city = JSON.parse(await readFile(path.join(ROOT, "src/data/parks-city.json"), "utf8"));
await mkdir(OUT, { recursive: true });

// Start from the manifest already on disk so a short re-run cannot erase the
// record of photos fetched earlier.
let previous = { parks: [] };
try { previous = JSON.parse(await readFile(MANIFEST, "utf8")); } catch { /* first run */ }
const before = new Map((previous.parks ?? []).map((p) => [p.slug, p]));

const manifest = {
  _note:
    "City of West Linn park photos, staged pending written permission. Not licensed for use. Do not copy into public/ or commit.",
  updated: today,
  parks: city.parks.map((p) => before.get(p.slug) ?? { slug: p.slug, name: p.name, page: p.cityUrl, pending: true, photos: [] }),
};
let saved = 0, kept = 0, failed = 0, empty = 0;

for (const [i, park] of city.parks.entries()) {
  if (!/^[a-z0-9-]+$/.test(park.slug)) throw new Error(`Unexpected park slug "${park.slug}".`);
  const old = manifest.parks[i];
  const dir = path.join(OUT, park.slug);

  // Nothing to do for a park already read whose photos are all here.
  const complete =
    !old.pending && !old.error && old.photos.every((r) => !r.error) &&
    (await Promise.all(old.photos.map((r) => onDisk(path.join(OUT, r.file))))).every(Boolean);
  if (complete && !REFRESH) { kept += old.photos.length; continue; }

  const entry = { slug: park.slug, name: park.name, page: park.cityUrl, photos: [] };
  try {
    const html = await polite(park.cityUrl, (res) => res.text());
    const photos = photosIn(html);
    if (photos.length) await mkdir(dir, { recursive: true });
    else { empty++; console.warn(`${park.slug}: no photos found on the City page. Check the page if that is a surprise.`); }

    const known = new Map(old.photos.map((r) => [r.source, r]));
    const used = new Set();
    // Keep the names already recorded for sources we have seen before.
    for (const p of photos) if (known.has(p.url)) used.add(path.basename(known.get(p.url).file).toLowerCase());

    for (const photo of photos) {
      const prior = known.get(photo.url);
      const file = prior ? path.basename(prior.file) : fileNameFor(photo.url, used);
      const dest = path.join(dir, file);
      const row = { file: `${park.slug}/${file}`, source: photo.url, caption: photo.caption, lead: photo.lead, fetched: prior?.fetched ?? today };
      entry.photos.push(row);
      if (await onDisk(dest)) { kept++; continue; }
      try {
        const bytes = await polite(photo.url, async (res) => {
          if (!/^image\//.test(res.headers.get("content-type") ?? "")) {
            await res.body?.cancel();
            throw new Error("not an image");
          }
          return Buffer.from(await res.arrayBuffer());
        });
        const tmp = `${dest}.part`;
        await writeFile(tmp, bytes);
        await rename(tmp, dest);
        row.fetched = today;
        saved++;
      } catch (err) {
        row.error = String(err.message ?? err);
        failed++;
      }
    }
    console.log(`${park.slug}: ${photos.length} photo${photos.length === 1 ? "" : "s"}`);
  } catch (err) {
    // Keep what we knew about this park; just note that this read failed.
    entry.photos = old.photos;
    entry.error = String(err.message ?? err);
    failed++;
    console.warn(`${park.slug}: page failed (${entry.error})`);
  } finally {
    manifest.parks[i] = entry;
    // Saved after every park so a stopped run still leaves a complete record.
    await saveManifest(manifest);
  }
}

await saveManifest(manifest);
console.log(`Done. ${saved} saved, ${kept} already on disk, ${failed} failed, ${empty} park pages with no photos.`);
if (failed) process.exitCode = 1;
