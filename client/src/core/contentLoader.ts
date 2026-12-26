import { buildId } from "./diagStrip.js";

/**
 * One JSON file of the content pack. It lives at `content/*` under the site
 * base (BASE_URL is "/" everywhere except GitHub Pages): the Vite plugin serves
 * it in dev (client/vite.config.ts), Express serves it in production
 * (server/src/staticSite.ts), and the service worker puts a network-first cache
 * in front of it so a new pack goes live without a redeploy (ROADMAP §11 6.5).
 *
 * Asked for by build. GitHub Pages lets a browser keep a file for ten minutes
 * without asking again, and a slow line falls back on the service worker's
 * cache, so right after an update the new game ran on the old pack: the menu
 * named the new version and did not have its new mission. An address of its own
 * leaves nothing old to find.
 */
export async function loadContentJson(relPath: string): Promise<unknown> {
  const res = await fetch(`${import.meta.env.BASE_URL}content/${relPath}?v=${buildId()}`);
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${relPath}`);
  return res.json();
}
