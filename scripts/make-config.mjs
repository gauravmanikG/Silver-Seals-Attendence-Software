// Cloudflare Pages build step: writes config.js from environment variables,
// so the Gemini key never has to be stored in the GitHub repository.
//
//   Build command:  node scripts/make-config.mjs
//   Env variables:  GEMINI_API_KEY (required), GEMINI_MODEL (optional)
import { writeFileSync } from "node:fs";

const key = process.env.GEMINI_API_KEY || "";
const model = process.env.GEMINI_MODEL || "gemini-flash-latest";

if (!key) console.warn("WARNING: GEMINI_API_KEY is not set - users will have to enter a key in ⚙ Settings.");

writeFileSync(
  new URL("../config.js", import.meta.url),
  `window.APP_CONFIG = ${JSON.stringify({ GEMINI_API_KEY: key, GEMINI_MODEL: model }, null, 2)};\n`,
);
console.log(`config.js written (model: ${model}, key: ${key ? "set" : "missing"})`);
