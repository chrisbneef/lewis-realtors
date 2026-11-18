// Turns the hand-picked City photos into web-sized files for the park pages.
//
//   node scripts/publish-park-photos.mjs
//
// Reads the selection in src/data/park-photos-city.json (which photo, in what
// order, with our alt text and caption) and the full-size originals staged by
// scripts/fetch-park-photos.mjs. For each selected photo it writes three files
// to public/assets/parks/<slug>/:
//
//   <name>.webp        up to 1440px wide and 1080px tall, for the large frame
//   <name>-800.webp    for phones (only when the photo is wider than 800px)
//   <name>-thumb.webp  480x320, for cards and the gallery strip
//
// and records each photo's `src`, `width` and `height` back into the JSON. It
// never enlarges a small original. Photos dropped from the selection have their
// files removed, so the folder always matches the JSON.
import { readFile, writeFile, mkdir, readdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const STAGED = path.join(ROOT, "reference", "park-photos-city");
const DATA = path.join(ROOT, "src", "data", "park-photos-city.json");
const PUBLIC = path.join(ROOT, "public");
const FULL = 1440, TALLEST = 1080, SMALL = 800, THUMB = [480, 320];

const exists = (p) => stat(p).then(() => true, () => false);
const stemOf = (file) =>
  path.basename(file, path.extname(file)).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "photo";

const data = JSON.parse(await readFile(DATA, "utf8"));
let made = 0, kept = 0, removed = 0;

// Check the whole selection before touching a single file, so a mistake in one
// park cannot leave the others half written.
for (const [slug, photos] of Object.entries(data.parks)) {
  if (!/^[a-z0-9-]+$/.test(slug)) throw new Error(`Unexpected park slug "${slug}".`);
  const stems = new Set();
  for (const photo of photos) {
    if (!photo.from || !photo.alt || !photo.caption) throw new Error(`${slug}: every photo needs from, alt and caption.`);
    const stem = stemOf(photo.from);
    // "-800" and "-thumb" are the endings this script gives its own smaller files.
    if (/-(800|thumb)$/.test(stem)) throw new Error(`${slug}: ${photo.from} would be confused with a resized file. Rename the staged original.`);
    if (stems.has(stem)) throw new Error(`${slug}: two selected photos would both be named ${stem}.webp.`);
    stems.add(stem);
    const staged = await exists(path.join(STAGED, slug, photo.from));
    const published = (await exists(path.join(PUBLIC, "assets", "parks", slug, `${stem}.webp`))) && photo.width && photo.height;
    if (!staged && !published) {
      throw new Error(`${slug}: ${photo.from} is not staged and has not been published. Run scripts/fetch-park-photos.mjs first.`);
    }
  }
}

for (const [slug, photos] of Object.entries(data.parks)) {
  if (!/^[a-z0-9-]+$/.test(slug)) throw new Error(`Unexpected park slug "${slug}".`);
  const dir = path.join(PUBLIC, "assets", "parks", slug);
  await mkdir(dir, { recursive: true });
  const wanted = new Set();

  for (const photo of photos) {
    if (!photo.from || !photo.alt || !photo.caption) throw new Error(`${slug}: every photo needs from, alt and caption.`);
    const stem = stemOf(photo.from);
    if (wanted.has(`${stem}.webp`)) throw new Error(`${slug}: two selected photos would both be named ${stem}.webp.`);
    const source = path.join(STAGED, slug, photo.from);
    const full = path.join(dir, `${stem}.webp`);
    photo.src = `/assets/parks/${slug}/${stem}.webp`;

    if (await exists(source)) {
      // rotate() applies the camera's orientation flag before anything else.
      const info = await sharp(source, { failOn: "error" }).rotate()
        .resize({ width: FULL, height: TALLEST, fit: "inside", withoutEnlargement: true }).webp({ quality: 72 }).toFile(full);
      photo.width = info.width;
      photo.height = info.height;
      if (info.width > SMALL) {
        await sharp(source, { failOn: "error" }).rotate().resize({ width: SMALL }).webp({ quality: 70 })
          .toFile(path.join(dir, `${stem}-800.webp`));
      }
      await sharp(source, { failOn: "error" }).rotate()
        .resize(THUMB[0], THUMB[1], { fit: "cover", position: photo.thumbAt ?? "attention" }).webp({ quality: 70 })
        .toFile(path.join(dir, `${stem}-thumb.webp`));
      made++;
    } else if ((await exists(full)) && photo.width && photo.height) {
      kept++; // no staged original on this machine; the published files stand
    } else {
      throw new Error(`${slug}: ${photo.from} is not staged and has not been published. Run scripts/fetch-park-photos.mjs first.`);
    }
    wanted.add(`${stem}.webp`).add(`${stem}-thumb.webp`);
    if (photo.width > SMALL) wanted.add(`${stem}-800.webp`);
  }

  for (const file of await readdir(dir)) {
    if (!wanted.has(file)) { await rm(path.join(dir, file)); removed++; }
  }
}

// A park taken out of the selection loses its folder too. Only folders are
// touched here; the loose files in public/assets/parks/ belong to parks.json.
const parksDir = path.join(PUBLIC, "assets", "parks");
for (const entry of await readdir(parksDir, { withFileTypes: true })) {
  if (entry.isDirectory() && !data.parks[entry.name]) { await rm(path.join(parksDir, entry.name), { recursive: true }); removed++; }
}

await writeFile(DATA, JSON.stringify(data, null, 2) + "\n");
console.log(`${made} photos written, ${kept} left as published, ${removed} stale files removed.`);
