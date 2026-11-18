// Whether the Community Hub (/community and everything under it) is public.
//
// While `communityHub.listed` is false in site.json the hub is live but
// unlisted, so it can be reviewed at its real address before launch:
//   - it is left out of the site menu and footer
//   - its pages carry a "noindex" tag, so search engines do not list them
//   - it is left out of the sitemap and llms.txt
//   - neighborhood pages do not link to the parks inside them
//
// To launch: set `communityHub.listed` to true and rebuild. Then put back the
// two links in src/content/blog/west-linn-parks-and-trails.md:
//   after "Here are the ones worth knowing first."
//     For the full list, with a map and what each park has, see [every West Linn park](/community/parks).
//   at the end of the "river town" paragraph
//     For every ramp and river spot in one place, see the [river access guide](/community/river-access).
import site from "../data/site.json";

export const HUB_PATH = "/community";
export const hubListed = site.communityHub?.listed !== false;

const inHub = (path) => path === HUB_PATH || path.startsWith(`${HUB_PATH}/`);

/** The site menu, without the hub while it is unlisted. */
export const navItems = site.nav.filter((item) => hubListed || !inHub(item.href));

/** True for a page that should be kept out of search results for now. */
export const isUnlisted = (path) => !hubListed && inHub(path);
