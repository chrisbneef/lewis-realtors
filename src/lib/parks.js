// Parks for the Community Hub. Two files feed this, and they stay separate:
//
//   parks-city.json  What the City of West Linn publishes (name, address,
//                    amenity tags, coordinates). Written by scripts/fetch-parks.mjs.
//   parks.json       Our own short summary and notes per park, hand-written from
//                    the City's pages. Never generated.
//
// Coordinates are [lng, lat], matching neighborhood-boundaries.json.
import city from "../data/parks-city.json";
import notes from "../data/parks.json";
import cityPhotos from "../data/park-photos-city.json";
import boundaries from "../data/neighborhood-boundaries.json";
import neighborhoods from "../data/neighborhoods.json";
import { assignNeighborhood } from "./geo.js";
import { existsSync, readdirSync } from "node:fs";

export const citywide = notes.citywide;
export const parkSources = notes.sources;
export const cityListUrl = city.sourceUrl;

const longDate = (iso) =>
  new Date(iso).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });

/** When the park facts were last checked against the City's pages. */
export const checkedIso = notes.checked;
export const checkedLabel = longDate(`${notes.checked}T12:00:00Z`);

// The filters people actually ask for. `tags` are the City's own amenity
// labels; `also` lets parks.json add one the City states in prose but did not tag.
export const FACETS = [
  { id: "trails", label: "Trails and paths", tags: ["Trails", "Paths"] },
  { id: "river", label: "River access", tags: ["River Access"] },
  { id: "boat", label: "Boat ramp", tags: ["Boat Ramp"] },
  { id: "playground", label: "Playground", tags: ["Play Structure"] },
  { id: "shelter", label: "Picnic shelter", tags: ["Covered Picnic Shelter"] },
  { id: "fields", label: "Sport fields", tags: ["Athletic Fields"] },
  { id: "courts", label: "Courts", tags: ["Basketball Court", "Tennis Court"] },
  { id: "pickleball", label: "Pickleball", tags: [] },
  { id: "dogs", label: "Off-leash dog area", tags: ["Off-Leash Dog Park"] },
  { id: "spray", label: "Spray pad", tags: ["Spray Park"] },
  { id: "restroom", label: "Restrooms", tags: ["Restroom"] },
  { id: "accessible", label: "Accessible features", tags: ["Handicap Accessible"] },
];

// The City's tags, regrouped for the park page. Labels are ours where the
// City's wording is dated ("Handicap Accessible") or terse ("Water Area").
const AMENITY_GROUPS = [
  {
    title: "Trails and nature",
    items: { "Trails": "Trails", "Paths": "Paths", "Natural Area": "Natural area", "Wildlife Viewing": "Wildlife viewing" },
  },
  {
    title: "Water",
    items: { "River Access": "River access", "Boat Ramp": "Boat ramp", "Water Area": "Water area", "Spray Park": "Spray pad" },
  },
  {
    title: "Play and sport",
    items: {
      "Play Structure": "Playground",
      "Athletic Fields": "Sport fields",
      "Basketball Court": "Basketball court",
      "Tennis Court": "Tennis court",
      "Volleyball": "Volleyball",
      "Horseshoe Pits": "Horseshoe pits",
      "Skate Park": "Skate park",
      "Skate Area": "Skate area",
      "Off-Leash Dog Park": "Off-leash dog area",
      "Open Turf Area": "Open lawn",
    },
  },
  {
    title: "Comfort and gathering",
    items: {
      "Restroom": "Restrooms",
      "Picnic Tables": "Picnic tables",
      "Covered Picnic Shelter": "Covered picnic shelter",
      "Reservable Area": "Reservable area",
      "Barbeque": "Barbecue",
      "WiFi": "WiFi",
      "Handicap Accessible": "Accessible features",
    },
  },
];

// The Barrington Heights / Hidden Creek / Tanner Creek association shares one
// official boundary but has three neighborhood pages.
const BOUNDARY_PAGES = { "bht-enclaves": ["barrington-heights", "hidden-creek", "tanner-creek"] };
const hoodBySlug = Object.fromEntries(neighborhoods.map((h) => [h.slug, h]));
const pagesFor = (boundarySlug) =>
  (BOUNDARY_PAGES[boundarySlug] ?? [boundarySlug]).map((s) => hoodBySlug[s]).filter(Boolean);
const boundaryFor = (hoodSlug) =>
  boundaries.neighborhoods[hoodSlug]
    ? hoodSlug
    : Object.keys(BOUNDARY_PAGES).find((b) => BOUNDARY_PAGES[b].includes(hoodSlug)) ?? null;

const boundaryEntries = Object.entries(boundaries.neighborhoods).map(([slug, b]) => ({ slug, ...b }));

/** Great-circle distance in miles between two [lng, lat] points. */
export function milesBetween([lng1, lat1], [lng2, lat2]) {
  const rad = (d) => (d * Math.PI) / 180;
  const a =
    Math.sin(rad(lat2 - lat1) / 2) ** 2 +
    Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lng2 - lng1) / 2) ** 2;
  return 3958.8 * 2 * Math.asin(Math.sqrt(a));
}

/** The closest point to `pt` on the segment a-b. Planar is fine at city scale. */
function nearestOnSegment(pt, a, b) {
  const k = Math.cos((pt[1] * Math.PI) / 180); // shrink longitude to match latitude
  const ax = (a[0] - pt[0]) * k, ay = a[1] - pt[1];
  const bx = (b[0] - pt[0]) * k, by = b[1] - pt[1];
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

/** Miles from a point to the nearest edge of a neighborhood boundary. */
function milesToBoundary(pt, b) {
  let best = Infinity;
  for (const poly of b.polygons) {
    const ring = poly[0];
    for (let i = 0; i < ring.length - 1; i++) {
      best = Math.min(best, milesBetween(pt, nearestOnSegment(pt, ring[i], ring[i + 1])));
    }
  }
  return best;
}

function facetsOf(tags, note) {
  const also = note.also ?? [];
  return FACETS.filter(
    (f) =>
      f.tags.some((t) => tags.includes(t)) ||
      also.includes(f.id) ||
      (f.id === "pickleball" && note.pickleball)
  ).map((f) => f.id);
}

// Labels for what parks.json adds through `also`, and where each one is listed.
const ALSO = {
  playground: ["Play and sport", "Playground"],
  restroom: ["Comfort and gathering", "Restrooms"],
  trails: ["Trails and nature", "Trails"],
};

function groupsOf(tags, note) {
  // `hide` drops a City tag that the City's own park page contradicts.
  const shown = tags.filter((t) => !(note.hide ?? []).includes(t));
  const groups = AMENITY_GROUPS.map((g) => ({
    title: g.title,
    items: Object.entries(g.items).filter(([tag]) => shown.includes(tag)).map(([, label]) => label),
  }));
  const add = (title, label) => {
    const g = groups.find((x) => x.title === title);
    if (!g.items.includes(label)) g.items.push(label);
  };
  for (const id of note.also ?? []) if (ALSO[id]) add(...ALSO[id]);
  if (note.pickleball) add("Play and sport", "Pickleball");
  return groups.filter((g) => g.items.length);
}

// Photos come from two places. parks.json holds the freely licensed ones, each
// with its license on record. park-photos-city.json holds the City's own photos,
// credited to the City and linked to the park's City page.
const variant = (src, tag) => src.replace(/\.(jpg|webp)$/, `-${tag}.$1`);
const SMALL_WIDTH = 800;

function checkedPhoto(slug, photo, required, where) {
  const missing = required.filter((f) => !photo[f]);
  if (missing.length) throw new Error(`Photo for "${slug}" is missing: ${missing.join(", ")}.`);
  if (!where.test(photo.src)) throw new Error(`Photo for "${slug}": ${photo.src} is not where this kind of photo is kept.`);
  // Phones are sent a narrower file when the photo is wide enough to have one.
  const small = photo.width > SMALL_WIDTH ? variant(photo.src, "800") : photo.src;
  const thumb = variant(photo.src, "thumb");
  for (const file of new Set([photo.src, small, thumb])) {
    if (!existsSync(`public${file}`)) throw new Error(`Photo for "${slug}": public${file} is not on disk.`);
  }
  // A portrait, a panorama or a small original is shown whole, never cropped
  // or stretched to fill the frame.
  const whole = photo.height > photo.width || photo.width / photo.height > 2.1 || photo.width < 1000;
  return { ...photo, small, thumb, whole };
}

// `changes` is required on a licensed photo: the Creative Commons licenses ask
// us to say when a photo has been cropped or resized.
const LICENSED_FIELDS = ["src", "width", "height", "alt", "caption", "credit", "license", "licenseUrl", "sourceUrl", "changes"];
const CITY_FIELDS = ["src", "width", "height", "alt", "caption"];
// Licensed photos sit loose in public/assets/parks/. Each park's folder there
// belongs to the City photos and is managed by scripts/publish-park-photos.mjs.
const LICENSED_AT = /^\/assets\/parks\/[a-z0-9-]+\.jpg$/;
const cityAt = (slug) => new RegExp(`^/assets/parks/${slug}/[a-z0-9-]+\\.webp$`);

function photosOf(c, note) {
  const licensed = note.photo ? [{ ...checkedPhoto(c.slug, note.photo, LICENSED_FIELDS, LICENSED_AT), kind: "licensed" }] : [];
  const fromCity = (cityPhotos.parks[c.slug] ?? []).map((p) => ({
    ...checkedPhoto(c.slug, p, CITY_FIELDS, cityAt(c.slug)),
    kind: "city",
    credit: cityPhotos.credit,
    sourceUrl: c.cityUrl,
  }));
  return [...licensed, ...fromCity];
}

function build(c) {
  const note = notes.parks[c.slug];
  // A renamed or new City park must get its own notes before it can publish.
  if (!note?.summary) throw new Error(`parks.json has no summary for "${c.slug}" (${c.name}). Add one before building.`);
  const inside = assignNeighborhood(c.coord, boundaryEntries);
  const photos = photosOf(c, note);
  // The two closest other boundaries, for "nearby neighborhoods".
  const near = boundaryEntries
    .filter((b) => b.slug !== inside && b.slug !== "stafford")
    .map((b) => ({ slug: b.slug, miles: milesToBoundary(c.coord, b) }))
    .sort((a, b) => a.miles - b.miles)
    .slice(0, 2);

  return {
    slug: c.slug,
    name: note.name ?? c.name,
    kicker: note.kicker ?? "City park",
    summary: note.summary ?? null,
    acres: note.acres ?? null,
    acresLabel: note.acres ? `${note.acresApprox ? "About " : ""}${note.acres} acres` : null,
    river: note.river ?? null,
    dogs: note.dogs ?? "leash",
    restrooms: note.restrooms ?? null,
    reservable: note.reservable === true,
    noDirections: note.noDirections === true,
    pickleball: note.pickleball ?? null,
    managedBy: note.managedBy ?? null,
    featured: note.featured === true,
    details: note.details ?? [],
    links: note.links ?? [],
    photos,
    photo: photos[0] ?? null,
    // Cards carry no credit of their own, so they use a City photo where there is
    // one; the page-level "Photos: City of West Linn" line covers those.
    cardPhoto: photos.find((p) => p.kind === "city") ?? null,
    tallPhotos: photos.some((p) => p.height > p.width),
    address: note.address ?? c.address,
    cityUrl: c.cityUrl,
    coord: c.coord,
    coordSource: c.coordSource,
    tags: c.amenities,
    facets: facetsOf(c.amenities, note),
    groups: groupsOf(c.amenities, note),
    boundary: inside,
    hoods: inside ? pagesFor(inside) : [],
    nearHoods: near.flatMap((n) => pagesFor(n.slug)),
  };
}

export const parks = city.parks.map(build).sort((a, b) => a.name.localeCompare(b.name));

// And the reverse: notes for a park the City no longer lists are a mistake too.
for (const slug of Object.keys(notes.parks)) {
  if (!city.parks.some((c) => c.slug === slug)) throw new Error(`parks.json has notes for "${slug}", which is not in parks-city.json.`);
}

for (const slug of Object.keys(cityPhotos.parks)) {
  if (!city.parks.some((c) => c.slug === slug)) throw new Error(`park-photos-city.json has photos for "${slug}", which is not in parks-city.json.`);
}

// A City photo taken out of the selection must come off the site too. Any file
// in a park's photo folder that the selection does not account for stops the build.
const PHOTO_ROOT = "public/assets/parks";
for (const entry of existsSync(PHOTO_ROOT) ? readdirSync(PHOTO_ROOT, { withFileTypes: true }) : []) {
  if (!entry.isDirectory()) continue;
  const expected = new Set(
    (parks.find((p) => p.slug === entry.name)?.photos ?? [])
      .filter((p) => p.kind === "city")
      .flatMap((p) => [p.src, p.small, p.thumb].map((f) => f.split("/").pop()))
  );
  for (const file of readdirSync(`${PHOTO_ROOT}/${entry.name}`)) {
    if (!expected.has(file)) {
      throw new Error(`${PHOTO_ROOT}/${entry.name}/${file} is not in park-photos-city.json. Run scripts/publish-park-photos.mjs to remove it.`);
    }
  }
}

/** True while at least one City photo is published, so the credit lines can follow. */
export const hasCityPhotos = parks.some((p) => p.photos.some((ph) => ph.kind === "city"));

export const parkBySlug = (slug) => parks.find((p) => p.slug === slug) ?? null;
export const parksWith = (facetId) => parks.filter((p) => p.facets.includes(facetId));
export const facetLabel = (id) => FACETS.find((f) => f.id === id)?.label ?? id;

/** Parks whose City map point falls inside a neighborhood's official boundary. */
export function parksIn(hoodSlug) {
  const b = boundaryFor(hoodSlug);
  return b ? parks.filter((p) => p.boundary === b) : [];
}

/** The n closest other parks, with straight-line miles. */
export function nearestParks(park, n = 3) {
  return parks
    .filter((p) => p.slug !== park.slug)
    .map((p) => ({ park: p, miles: milesBetween(park.coord, p.coord) }))
    .sort((a, b) => a.miles - b.miles)
    .slice(0, n);
}

/** "Bolton", "Bolton and Sunset", "A, B and C". */
export function listNames(items) {
  const names = items.map((i) => i.name ?? i);
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/** 2 -> "Two". Falls back to the digits past ten. */
export function numberWord(n) {
  return ["Zero", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten"][n] ?? String(n);
}

/** Marker payload for the Leaflet map script. */
export const mapPoint = (p) => ({ name: p.name, slug: p.slug, coord: p.coord, kicker: p.kicker });
/** Same, with boat ramps flagged so the river map can draw them solid. */
export const riverMapPoint = (p) => ({ ...mapPoint(p), strong: p.facets.includes("boat") });
