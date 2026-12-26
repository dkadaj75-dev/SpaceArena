import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import { VitePWA } from "vite-plugin-pwa";
import { persistEditorConfig, removeEditorConfig } from "../shared/src/content/editorPersistence.js";
import { stripStylesheetComments } from "./src/build/stylesheetComments.js";
import { versionLabel } from "./src/build/version.js";
import { MAX_UPLOAD_BYTES, uploadEditorModel } from "./src/editor/editorUploadModel.js";

// Repo-root content/ directory (client/ is one level down).
const CONTENT_DIR = fileURLToPath(new URL("../content/", import.meta.url));

/**
 * Dev only. Vite lets browsers keep a pre-bundled dependency for a year. That is safe for `chunk.js?v=<hash>`,
 * but a chunk the engine imports on demand has no `?v=` in its address, while its contents name others that do.
 * After the next re-bundle, a phone that has been here before still holds the old one, which asks for files that
 * are gone. One of them, `rgbdDecode.fragment`, prepares the table every PBR material waits for: the phone then
 * loaded every model and drew none of them. So those are checked on every visit.
 */
function freshDependenciesPlugin(): Plugin {
  return {
    name: "space-arena:fresh-dependencies",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (/\/deps\/[^?]+$/.test(req.url ?? "")) {
          const setHeader = res.setHeader.bind(res);
          res.setHeader = (name, value) => setHeader(name, /^cache-control$/i.test(name) ? "no-cache" : value);
        }
        next();
      });
    },
  };
}

/**
 * Phase 0 task 0.5 — content pipeline plugin.
 *
 * How content reaches the client in dev: this plugin adds a middleware that
 * serves the repo `content/` tree at the `/content/*` URL prefix, so the client
 * can `fetch("/content/manifest.json")` with no publicDir copying. (Production
 * static serving is wired in a later phase alongside the server build.)
 *
 * Hot-reload: it watches `content/**\/*.json`; on change it reads the file and
 * pushes a custom HMR event `content:changed` (or `content:error` on bad JSON)
 * over the Vite websocket. The client module in src/core/contentHotReload.ts
 * subscribes and calls ConfigService.replace().
 */
function contentPipelinePlugin(): Plugin {
  return {
    name: "space-arena:content-pipeline",
    configureServer(server) {
      // Dev-only editor persistence. It accepts only a content-relative JSON path.
      server.middlewares.use("/__editor/save", (req, res, next) => {
        if (req.method !== "POST") return next();
        let body = "";
        req.on("data", (part: Buffer) => {
          body += part.toString();
        });
        req.on("end", () => {
          void (async () => {
            try {
              const payload: unknown = JSON.parse(body);
              if (!isSaveRequest(payload)) throw new Error("expected { path, json }");
              const result = await persistEditorConfig(CONTENT_DIR, payload);
              res.setHeader("Content-Type", "application/json");
              res.end(JSON.stringify({ ok: true, ...result }));
            } catch (error) {
              res.statusCode = 400;
              res.end(JSON.stringify({ ok: false, error: String(error) }));
            }
          })();
        });
      });
      // Dev-only editor deletion, the mirror of /__editor/save: it removes the
      // file AND its manifest entry so a delete survives reload.
      server.middlewares.use("/__editor/delete", (req, res, next) => {
        if (req.method !== "POST") return next();
        let body = "";
        req.on("data", (part: Buffer) => {
          body += part.toString();
        });
        req.on("end", () => {
          void (async () => {
            try {
              const payload: unknown = JSON.parse(body);
              if (!isDeleteRequest(payload)) throw new Error("expected { path }");
              const result = await removeEditorConfig(CONTENT_DIR, payload);
              res.setHeader("Content-Type", "application/json");
              res.end(JSON.stringify({ ok: true, ...result }));
            } catch (error) {
              res.statusCode = 400;
              res.end(JSON.stringify({ ok: false, error: String(error) }));
            }
          })();
        });
      });
      server.middlewares.use("/__editor/upload-model", (req, res, next) => {
        if (req.method !== "POST") return next();
        const chunks: Buffer[] = [];
        let size = 0;
        let rejected = false;
        req.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_UPLOAD_BYTES) rejected = true;
          else chunks.push(chunk);
        });
        req.on("end", () => {
          void (async () => {
            const requestedPath = new URL(req.url ?? "", "http://editor.local").searchParams.get("path") ?? "";
            const result = rejected
              ? { status: 413, body: { ok: false, reason: "model exceeds the 32 MB upload limit" } }
              : await uploadEditorModel(CONTENT_DIR, requestedPath, Buffer.concat(chunks));
            res.statusCode = result.status;
            res.setHeader("Content-Type", "application/json");
            res.end(JSON.stringify(result.body));
          })().catch((error) => {
            res.statusCode = 500;
            res.end(JSON.stringify({ ok: false, reason: String(error) }));
          });
        });
      });
      // Dev-only: list image assets under content/ for the Skins tool, so a
      // designer who drops a plate under content/textures/ can point a texture
      // config at it without typing the path.
      server.middlewares.use("/__editor/list-textures", (req, res) => {
        void (async () => {
          const found: string[] = [];
          const walk = async (dir: string): Promise<void> => {
            for (const entry of await readdir(dir, { withFileTypes: true })) {
              const abs = path.join(dir, entry.name);
              if (entry.isDirectory()) await walk(abs);
              else if (/\.(png|jpe?g|webp|ktx2)$/i.test(entry.name)) {
                found.push(path.relative(CONTENT_DIR, abs).split(path.sep).join("/"));
              }
            }
          };
          try {
            await walk(CONTENT_DIR);
            res.setHeader("Content-Type", "application/json");
            res.end(JSON.stringify({ textures: found.sort() }));
          } catch (error) {
            res.statusCode = 500;
            res.end(JSON.stringify({ textures: [], error: String(error) }));
          }
        })();
      });

      // Dev-only: list binary model assets under content/ for the Ship tool's picker.
      server.middlewares.use("/__editor/list-models", (req, res) => {
        void (async () => {
          const found: string[] = [];
          const walk = async (dir: string): Promise<void> => {
            for (const entry of await readdir(dir, { withFileTypes: true })) {
              const abs = path.join(dir, entry.name);
              if (entry.isDirectory()) await walk(abs);
              else if (/\.gl(b|tf)$/i.test(entry.name)) found.push(path.relative(CONTENT_DIR, abs).split(path.sep).join("/"));
            }
          };
          try {
            await walk(CONTENT_DIR);
            res.setHeader("Content-Type", "application/json");
            res.end(JSON.stringify({ models: found.sort() }));
          } catch (error) {
            res.statusCode = 500;
            res.end(JSON.stringify({ models: [], error: String(error) }));
          }
        })();
      });

      // --- Serve /content/* from the repo content dir ---
      server.middlewares.use((req, res, next) => {
        const url = req.url;
        if (!url || !url.startsWith("/content/")) return next();
        const rel = decodeURIComponent(url.slice("/content/".length).split("?")[0]);
        const abs = path.join(CONTENT_DIR, rel);
        // Path-traversal guard.
        if (!abs.startsWith(CONTENT_DIR)) {
          res.statusCode = 403;
          return res.end("forbidden");
        }
        // Binary assets (GLB buffers, skybox panoramas, textures) must not go
        // through utf8 — a .webp served as utf8 "JSON" still 200s but never
        // decodes, so the sky silently falls back to the dim solid tint.
        const binaryMime: Record<string, string> = {
          ".glb": "model/gltf-binary",
          ".bin": "application/octet-stream",
          ".webp": "image/webp",
          ".png": "image/png",
          ".jpg": "image/jpeg",
          ".jpeg": "image/jpeg",
          ".ktx2": "image/ktx2",
          ".mp3": "audio/mpeg",
          ".ogg": "audio/ogg",
          ".wav": "audio/wav",
        };
        const ext = (/\.[a-z0-9]+$/i.exec(rel)?.[0] ?? "").toLowerCase();
        const mime = binaryMime[ext];
        if (mime) {
          // `no-cache` still asks every time, so a replaced model shows up at once;
          // the tag only spares a phone on Wi-Fi from downloading it all again.
          void (async () => {
            const file = await stat(abs);
            const tag = `"${file.size.toString(36)}-${Math.round(file.mtimeMs).toString(36)}"`;
            res.setHeader("Content-Type", mime);
            res.setHeader("Cache-Control", "no-cache");
            res.setHeader("ETag", tag);
            if (req.headers["if-none-match"] === tag) res.statusCode = 304;
            res.end(res.statusCode === 304 ? undefined : await readFile(abs));
          })().catch(() => {
            res.statusCode = 404;
            res.end("not found");
          });
          return;
        }
        readFile(abs, "utf8").then(
          (text) => {
            res.setHeader("Content-Type", "application/json; charset=utf-8");
            res.setHeader("Cache-Control", "no-store");
            res.end(text);
          },
          () => {
            res.statusCode = 404;
            res.end("not found");
          },
        );
      });

      // --- Watch content for hot-reload ---
      // Note: chokidar v4 (Vite 7) dropped glob support — watch the directory
      // itself and filter for .json inside push().
      server.watcher.add(CONTENT_DIR);

      /**
       * A save is not atomic. An editor (or our own /__editor/save) truncates
       * the file and writes it in pieces, chokidar fires on the truncate, and
       * the read lands on half a file — "Unexpected end of JSON input", logged
       * as a red error about a config that is in fact perfectly fine, on every
       * save of a large theme. Retry once before believing it: a torn read is
       * settled within milliseconds, a genuinely broken file is not.
       *
       * The first failure is still reported, flagged `transient` so the client
       * logs it at debug rather than error — there when something is being
       * diagnosed, out of the way when it is not.
       */
      const RETRY_MS = 100;
      const push = async (file: string, attempt = 1): Promise<void> => {
        if (!file.endsWith(".json") || !path.resolve(file).startsWith(CONTENT_DIR)) return;
        const rel = path.relative(CONTENT_DIR, file).split(path.sep).join("/");
        try {
          const json = JSON.parse(await readFile(file, "utf8"));
          server.ws.send({ type: "custom", event: "content:changed", data: { file: rel, json } });
        } catch (err) {
          const transient = attempt === 1;
          server.ws.send({
            type: "custom",
            event: "content:error",
            data: { file: rel, message: String(err), transient },
          });
          if (!transient) return;
          await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
          await push(file, attempt + 1);
        }
      };

      server.watcher.on("change", (f) => void push(f));
      server.watcher.on("add", (f) => void push(f));
    },
  };
}

/** Keeps the comments in our CSS-in-TypeScript out of the shipped bundle. */
function stylesheetCommentsPlugin(): Plugin {
  return {
    name: "space-arena:stylesheet-comments",
    apply: "build",
    transform(code, id) {
      if (!/\/client\/src\/.+\.ts$/.test(id)) return null;
      const stripped = stripStylesheetComments(code, (source) => this.parse(source));
      return stripped === null ? null : { code: stripped, map: null };
    },
  };
}

function isSaveRequest(value: unknown): value is { path: string; json: unknown } {
  return typeof value === "object" && value !== null && typeof (value as { path?: unknown }).path === "string" && "json" in value;
}

function isDeleteRequest(value: unknown): value is { path: string } {
  return typeof value === "object" && value !== null && typeof (value as { path?: unknown }).path === "string";
}

/**
 * Chunk layout (ROADMAP §11 6.3).
 *
 * Split along *rate-of-change* boundaries so a deploy invalidates as little of
 * the browser cache as possible — every chunk here is content-hashed and served
 * `immutable` by the production server (server/src/staticSite.ts):
 *
 *   babylon-core    — @babylonjs/core. Enormous, and changes only on an engine
 *                     upgrade. One chunk, never subdivided: Babylon's internal
 *                     module graph has cycles, and splitting it invites
 *                     temporal-dead-zone crashes at load.
 *   babylon-loaders — @babylonjs/loaders (the glTF importer). Depends on core,
 *                     nothing depends on it, and it is `import()`ed lazily by
 *                     AssetRegistry — so it stays OUT of the initial payload.
 *   vendor          — colyseus.js, @colyseus/schema, zod. Small, stable.
 *   index (entry)   — game code + @space-arena/shared.
 *
 * The dev editor is deliberately NOT listed here. Rollup already splits it on
 * the `import("./editor/EditorShell.js")` in main.ts, emitting a lazy
 * `EditorShell-*.js`; naming it in manualChunks instead makes Vite treat it as a
 * chunk of the entry and emit a `<link rel=modulepreload>` for it — the exact
 * opposite of what we want. (In a production build the whole
 * `import.meta.env.DEV` branch is tree-shaken and no editor chunk exists at all;
 * tools/bundle-budget.ts asserts that, and fails on editor code in any initial
 * chunk.)
 *
 * The graph is a DAG (entry → vendor/babylon-*, babylon-loaders → babylon-core),
 * so there is no cross-chunk initialization cycle.
 */
function manualChunks(id: string): string | undefined {
  // Workspace source — including the symlinked @space-arena/shared package —
  // resolves to a real path outside node_modules, and stays in the entry chunk.
  const file = id.split("\\").join("/");
  if (!file.includes("/node_modules/")) return undefined;

  if (file.includes("/@babylonjs/loaders/")) return "babylon-loaders";
  if (file.includes("/@babylonjs/")) return "babylon-core";
  return "vendor";
}

// Where the site is mounted. "/" everywhere except GitHub Pages, which serves
// project sites from a `/<repo>/` subpath — the deploy workflow sets
// SPACE_ARENA_BASE. Vite guarantees import.meta.env.BASE_URL ends in "/", so
// normalize here and build the manifest URLs below from the same value.
function siteBase(): string {
  const raw = process.env.SPACE_ARENA_BASE ?? "/";
  return raw.endsWith("/") ? raw : `${raw}/`;
}

/**
 * Build stamp, baked in at compile time and printed by the diagnostic strip and
 * the black-canvas banner. It exists because a stale service worker serving a
 * pre-fix shell is indistinguishable from a fix that did not work: both look
 * like "I reloaded and nothing changed". A screenshot that carries the build id
 * settles that in one glance, and a bug report that carries it is complete.
 */
function buildId(): string {
  let sha = "nogit";
  try {
    sha = execSync("git rev-parse --short HEAD", { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    /* not a checkout, or git is unavailable — the timestamp still identifies it */
  }
  return `${sha}-${Date.now().toString(36)}`;
}

const APP_VERSION = versionLabel(
  (JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }).version,
  process.env.GITHUB_RUN_NUMBER,
  new Date(),
);

/** The loading screen is on before any script is, so its version has to be in the page itself. */
function versionInPagePlugin(): Plugin {
  return { name: "space-arena:version-in-page", transformIndexHtml: (html) => html.replaceAll("%APP_VERSION%", APP_VERSION) };
}

export default defineConfig(({ command }) => ({
  base: siteBase(),
  define: {
    __BUILD_ID__: JSON.stringify(buildId()),
    __APP_VERSION__: JSON.stringify(APP_VERSION),
  },
  build: {
    rollupOptions: {
      output: { manualChunks },
    },
  },
  server: {
    host: true, // expose on LAN for phone testing (--host)
    // Honors a harness-assigned port (Claude Code preview autoPort); vite's own
    // busy-port auto-increment otherwise applies from the 5173 default.
    port: process.env.PORT ? Number(process.env.PORT) : undefined,
  },
  // Not the default `.vite`: devices kept year-long copies of what was served from there (see freshDependenciesPlugin).
  cacheDir: "node_modules/.vite-dev",
  plugins: [
    contentPipelinePlugin(),
    freshDependenciesPlugin(),
    stylesheetCommentsPlugin(),
    versionInPagePlugin(),
    VitePWA({
      // Off in dev: a service worker caching a Vite dev server is a debugging
      // nightmare, and the content hot-reload pipeline above would fight it.
      disable: command !== "build",
      // Ship a new SW as soon as one is built and take over silently. The game
      // is a single long-lived page; prompting mid-match would be worse.
      registerType: "autoUpdate",
      injectRegister: "auto",
      // No `includeAssets`: the workbox globPatterns below already sweep up
      // everything Vite copies out of public/ (icons, favicon, offline.html).
      // (The plugin still re-lists the manifest icons itself, so the generated
      // precache manifest holds a few duplicate url+revision pairs — workbox
      // collapses identical entries, and only *conflicting* ones would throw.)
      manifest: {
        name: "Orion's Arm",
        short_name: "Orion's Arm",
        description: "One-thumb tactical space combat. Fit your ship, manage heat, win the arena.",
        id: siteBase(),
        start_url: siteBase(),
        scope: siteBase(),
        display: "standalone",
        // Installed builds open in landscape. The runtime
        // remains orientation-adaptive for browsers that cannot honour this.
        orientation: "landscape",
        // Matches index.html's <meta name="theme-color"> and the icon artwork.
        theme_color: "#0a0f1a",
        background_color: "#05070d",
        categories: ["games", "entertainment"],
        icons: [
          { src: `${siteBase()}icons/icon-192.png`, sizes: "192x192", type: "image/png", purpose: "any" },
          { src: `${siteBase()}icons/icon-512.png`, sizes: "512x512", type: "image/png", purpose: "any" },
          { src: `${siteBase()}icons/icon-maskable-512.png`, sizes: "512x512", type: "image/png", purpose: "maskable" },
          { src: `${siteBase()}favicon.svg`, sizes: "any", type: "image/svg+xml", purpose: "any" },
        ],
      },
      workbox: {
        // Precache the app shell: the HTML plus every chunk index.html loads
        // eagerly. Babylon is ~6 MB raw, well past workbox's 2 MB default.
        globPatterns: ["**/*.{js,css,html,svg,png,ico,webmanifest,woff2}"],
        // Two things the shell pattern sweeps up that no first load needs:
        //
        //  - Rajdhani's DEVANAGARI faces. @fontsource gates them behind
        //    `unicode-range: U+0900-097F,…`, so a browser never requests them —
        //    but `woff2` in the pattern above downloads all three at SW install
        //    anyway: 232,528 B, 69% of the entire woff2 payload.
        //  - The Constellation designer-shell chunks. Admin-only, reached
        //    through `openDesigner()`'s dynamic imports, and already excluded
        //    from the page-load budget by tools/bundle-budget.ts — they have
        //    no business in the install cost either.
        //
        // Both stay in dist/ and stay servable on demand; they are only dropped
        // from the up-front precache. Together 249,281 B of a 2.07 MB install.
        // Globbed, not named: the chunk hashes change every build.
        //
        // NOT done by switching to @fontsource's `latin-*` subset entrypoints:
        // those files declare their @font-face with NO `unicode-range`, so
        // importing latin + latin-ext yields two identically-descriptored faces,
        // the last wins for the whole family, and every ASCII glyph in the game
        // falls back to system-ui. (Orbitron has no latin-ext entrypoint at all.)
        globIgnores: [
          "**/*-devanagari-*-normal-*.woff2",
          "**/EditorShell-*.js",
          "**/EditorShell-*.css",
          "**/ModuleEditor-*.js",
          "**/ModuleEditor-*.css",
          "**/ShipManagerModules-*.js",
        ],
        maximumFileSizeToCacheInBytes: 12 * 1024 * 1024,
        // Nothing under these prefixes is a navigation: /api and the Colyseus
        // matchmaking POST must always hit the network, and /content is handled
        // by the network-first rule below. Anchored to siteBase(), not "/":
        // under a GitHub Pages subpath these live at /<repo>/api etc., so a
        // root-anchored regex would never match there.
        navigateFallbackDenylist: ["api/", "content/", "health", "monitor", "matchmake"].map(
          (prefix) => new RegExp(`^${siteBase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}${prefix}`),
        ),
        cleanupOutdatedCaches: true,
        clientsClaim: true,
        runtimeCaching: [
          {
            // ROADMAP S6: a content pack must go live WITHOUT a redeploy, so the
            // network is always tried first and the cache is only a fallback for
            // an offline (or very slow) player.
            urlPattern: /\/content\/.*\.json(\?.*)?$/,
            handler: "NetworkFirst",
            options: {
              cacheName: "space-arena-content-json",
              // 2s, not 5: the pack is ~300 small files, so on a link that is
              // merely slow rather than dead this is the difference between a
              // brief stall and minutes of dead time before the cache is used.
              networkTimeoutSeconds: 2,
              cacheableResponse: { statuses: [200] },
              // The whole pack twice over, or a game opened offline is missing part of it: each
              // build asks for its own copies (src/core/contentLoader.ts), so the last one's are here too.
              expiration: { maxEntries: 800, maxAgeSeconds: 30 * 24 * 60 * 60 },
            },
          },
          {
            // Binary pack assets keep their URLs when a pack regenerates, so
            // this was NetworkFirst to stop a cache serving old geometry inside
            // a world whose server collision had moved on.
            //
            // That cost far more than it bought. NetworkFirst pays a round trip
            // on EVERY asset even when the cache already holds it, so on mobile
            // data a warm install still re-fetched ~5 MB of terrain chunks,
            // textures and audio at 100-300 ms of latency apiece — the single
            // biggest reason the game ran worse off wifi.
            //
            // StaleWhileRevalidate serves the cached copy immediately and
            // refreshes in the background, so the stale-geometry window is one
            // load rather than forever: `registerType: "autoUpdate"` plus
            // `clientsClaim` and `cleanupOutdatedCaches` above mean a redeploy
            // activates a new worker promptly, and the revalidation behind this
            // frame has the correct asset ready for the next one.
            // maxEntries must fit a full arena: 32 terrain chunks + textures +
            // props + ship hulls + audio blew past the old 60-entry LRU.
            urlPattern: /\/content\/.*\.(glb|gltf|bin|png|jpe?g|webp|ktx2|mp3|ogg|wav)(\?.*)?$/,
            handler: "StaleWhileRevalidate",
            options: {
              cacheName: "space-arena-content-assets",
              cacheableResponse: { statuses: [200] },
              expiration: { maxEntries: 160, maxAgeSeconds: 30 * 24 * 60 * 60 },
            },
          },
        ],
        // The app shell is what an offline navigation gets: the game boots and
        // offline practice works off the cached content pack. `offline.html` is
        // the deeper fallback, reached from main.ts when the pack itself is
        // unavailable (see bootstrap()'s offline guard).
        navigateFallback: "index.html",
      },
      devOptions: { enabled: false },
    }),
  ],
}));
