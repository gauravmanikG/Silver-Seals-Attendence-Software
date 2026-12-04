# Silver Seals Attendance Software

Turns the scanned **Attendence Record** PDF (printed sheet + handwritten gate times) into an Excel file.

**Excel columns:** Date · Department · Punch Code · Name · Day Gate In · Day Gate Out · Night Gate In · Night Gate Out

It is a plain website (HTML + JavaScript, no backend). Everything runs in the browser; each page image is sent directly to Google Gemini to read the handwriting.

## How it works

1. Upload the PDF (all pages) - or photos of the pages.
2. The browser turns every page into an image and sends them to Gemini, 4 pages at a time (a 12-page PDF takes about 1–2 minutes).
3. A review table appears next to the page photo. Cells shown in **yellow** need a human check:
   - times Gemini auto-corrected (e.g. `67:57` → `07:57`) or was unsure about
   - duplicate or missing punch codes
   - a shift with Gate In but no Gate Out (or the other way round)
   - pages where the date could not be read (the date from the other pages is used)
4. Fix anything wrong (click a row to see its page), then **Download Excel**.

Employees with no gate times are kept in the Excel with blank time cells.

## Run on your computer

```bash
cp config.example.js config.js      # then paste your Gemini key into config.js
python -m http.server 8000          # any static file server works
```

Open http://localhost:8000. (Opening `index.html` directly by double-click does not work - browsers block the scripts on `file://`.)

## Deploy on Cloudflare (free)

`config.js` holds the API key and is **not** in GitHub (Google automatically disables Gemini keys found in public repos). Cloudflare creates it during the build:

1. Cloudflare dashboard → **Workers & Pages** → **Create** → **Continue with GitHub** → choose this repo.
2. Settings:
   - Project name: `silver-seals-attendence-software` (must match `name` in `wrangler.jsonc`)
   - Build command: `node scripts/make-config.mjs` (copies the site into `dist/` and writes `dist/config.js`)
   - Deploy command: `npx wrangler deploy` (uploads `dist/`)
3. **Advanced settings → Build variables** → add `GEMINI_API_KEY` = your key, click **Encrypt** (optional: `GEMINI_MODEL`).
4. Deploy. Every push to GitHub redeploys automatically.

**Recommended:** in Cloudflare **Zero Trust → Access → Applications**, add your `*.pages.dev` site with a policy allowing only your HR team's emails (free up to 50 users). The key is visible to anyone who can open the site.

## Settings

The **⚙ Settings** button lets a user enter a different Gemini key or model; it is saved only in that browser.

- `gemini-flash-lite-latest` (default) - about 10–20 s a page, accurate on the test sheet.
- `gemini-flash-latest` - about 100 s a page.

If the chosen model is busy ("high demand") or has used up its daily free-tier limit, the app automatically switches to the next model in `FALLBACK_MODELS` (`gemini.js`). Each model has its own daily limit. When every model is out of quota, Settings opens and asks for another API key.

## Files

| File | Purpose |
|---|---|
| `index.html`, `style.css` | Page layout |
| `app.js` | Upload, PDF → images, review table, Excel download |
| `gemini.js` | Prompt + request to Gemini |
| `logic.js` | Cleans times / dates / punch codes and finds cells to check |
| `config.example.js` | Template for `config.js` (API key + model) |
| `scripts/make-config.mjs` | Cloudflare build step that writes `config.js` |
| `vendor/` | [pdf.js](https://github.com/mozilla/pdf.js) 6.5.438 and [ExcelJS](https://github.com/exceljs/exceljs) 4.4.0 |
