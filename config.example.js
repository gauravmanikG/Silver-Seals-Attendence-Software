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

  // "gemini-flash-lite-latest" = fastest (~20s a page), default.
  // "gemini-flash-latest"      = slower (~100s a page).
  // If the chosen model is busy or out of daily quota, the app
  // automatically tries the others (see FALLBACK_MODELS in gemini.js).
  GEMINI_MODEL: "gemini-flash-lite-latest",
};
