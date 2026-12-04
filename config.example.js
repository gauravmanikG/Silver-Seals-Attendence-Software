// ─────────────────────────────────────────────────────────────
//  App settings - copy this file to "config.js" and fill it in.
// ─────────────────────────────────────────────────────────────
//  config.js is NOT pushed to GitHub (see .gitignore), because Google
//  automatically disables Gemini keys found in public repositories.
//  On Cloudflare, config.js is created during the build from the
//  GEMINI_API_KEY environment variable (see scripts/make-config.mjs).
//
//  Get a key at: https://aistudio.google.com/apikey
//  NOTE: anyone who opens the website can see this key.
// ─────────────────────────────────────────────────────────────
window.APP_CONFIG = {
  GEMINI_API_KEY: "",

  // "gemini-flash-latest" = fast and cheap.
  // "gemini-pro-latest"   = slower, better at messy handwriting.
  GEMINI_MODEL: "gemini-flash-latest",
};
