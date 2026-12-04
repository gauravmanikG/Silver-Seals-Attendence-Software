// Cloudflare build step: copies the website into dist/ and writes dist/config.js
// from environment variables, so the Gemini key is never stored in GitHub.
//
//   Build command:   node scripts/make-config.mjs
//   Deploy command:  npx wrangler deploy        (uploads dist/, see wrangler.jsonc)
//   Build variables: GEMINI_API_KEY (required), GEMINI_MODEL (optional)
import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";

const root = new URL("../", import.meta.url);
const dist = new URL("dist/", root);
const SITE_FILES = ["index.html", "style.css", "app.js", "gemini.js", "logic.js", "vendor"];

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist);
for (const f of SITE_FILES) cpSync(new URL(f, root), new URL(f, dist), { recursive: true });

const key = (process.env.GEMINI_API_KEY || "").trim();
const model = (process.env.GEMINI_MODEL || "gemini-flash-lite-latest").trim();
if (!key) console.warn("WARNING: GEMINI_API_KEY is not set - users will have to enter a key in ⚙ Settings.");

writeFileSync(
  new URL("config.js", dist),
  `window.APP_CONFIG = ${JSON.stringify({ GEMINI_API_KEY: key, GEMINI_MODEL: model }, null, 2)};\n`,
);
console.log(`dist/ ready (model: ${model}, key: ${key ? "set" : "MISSING"})`);
