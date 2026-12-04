import * as pdfjsLib from "./vendor/pdfjs/pdf.min.mjs";
import { readPage } from "./gemini.js";
import {
  buildRows, liveProblems, normalizeDate, normalizePunch, normalizeTime, EDIT_FIELDS, TIME_FIELDS,
} from "./logic.js";

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL("./vendor/pdfjs/pdf.worker.min.mjs", import.meta.url).href;
const WASM_URL = new URL("./vendor/pdfjs/wasm/", import.meta.url).href;
const MAX_SIDE = 2400; // px, long side of each page image sent to Gemini
const PARALLEL_PAGES = 4; // pages sent to Gemini at the same time

const $ = (id) => document.getElementById(id);
const state = {
  files: [],
  pages: [],       // [{ label, dataUrl }]
  results: [],     // Gemini answer per page, or null if that page failed
  rows: [],
  activePage: 0,
};

// ───────────────────────── Settings ─────────────────────────
// Older versions saved the model even when the user never changed it, which pinned
// browsers to an old default. Forget that value; only real choices are kept now.
localStorage.removeItem("gemini_model");
const MODEL_KEY = "gemini_model_choice";

function getSettings() {
  const cfg = window.APP_CONFIG || {};
  const saved = (localStorage.getItem("gemini_api_key") || "").trim();
  return {
    apiKey: (looksLikeKey(saved) ? saved : cfg.GEMINI_API_KEY || "").trim(),
    model: (localStorage.getItem(MODEL_KEY) || cfg.GEMINI_MODEL || "gemini-flash-lite-latest").trim(),
  };
}

function openSettings(message = "") {
  $("apiKeyInput").value = localStorage.getItem("gemini_api_key") || "";
  $("modelInput").value = getSettings().model;
  $("settingsMsg").textContent = message;
  $("settingsMsg").hidden = !message;
  $("keyStatus").hidden = !(window.APP_CONFIG || {}).GEMINI_API_KEY || !!message;
  $("settingsDialog").showModal();
}

// A Gemini key is one short token with no spaces; reject anything else (e.g. a whole pasted page).
const looksLikeKey = (k) => /^[A-Za-z0-9._\-]{20,200}$/.test(k);

$("settingsBtn").addEventListener("click", () => openSettings());
$("settingsDialog").querySelector('button[value="save"]').addEventListener("click", (e) => {
  const key = $("apiKeyInput").value.trim();
  if (key && !looksLikeKey(key)) {
    e.preventDefault();
    $("settingsMsg").textContent = "That doesn't look like a Gemini API key (it should be one short code with no spaces). Leave the box empty to use the built-in key.";
    $("settingsMsg").hidden = false;
  }
});
$("settingsDialog").addEventListener("close", () => {
  if ($("settingsDialog").returnValue !== "save") return;
  const key = $("apiKeyInput").value.trim();
  const model = $("modelInput").value.trim();
  const defaultModel = (window.APP_CONFIG || {}).GEMINI_MODEL || "gemini-flash-lite-latest";
  key ? localStorage.setItem("gemini_api_key", key) : localStorage.removeItem("gemini_api_key");
  // Only remember a model the user actually picked; otherwise follow the site's default.
  model && model !== defaultModel ? localStorage.setItem(MODEL_KEY, model) : localStorage.removeItem(MODEL_KEY);
});

// ───────────────────────── File picking ─────────────────────────
const isPdf = (f) => f.type === "application/pdf" || /\.pdf$/i.test(f.name);

function setFiles(list) {
  state.files = [...list]
    .filter((f) => isPdf(f) || f.type.startsWith("image/"))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  $("fileList").replaceChildren(...state.files.map((f) => {
    const li = document.createElement("li");
    li.textContent = `${f.name} (${(f.size / 1024 / 1024).toFixed(1)} MB)`;
    return li;
  }));
  $("processBtn").disabled = state.files.length === 0;
}

$("fileInput").addEventListener("change", (e) => setFiles(e.target.files));
const drop = $("dropZone");
drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("over"); });
drop.addEventListener("dragleave", () => drop.classList.remove("over"));
drop.addEventListener("drop", (e) => {
  e.preventDefault();
  drop.classList.remove("over");
  setFiles(e.dataTransfer.files);
});

// ───────────────────────── PDF / image → page images ─────────────────────────
function canvasFor(w, h) {
  const scale = Math.min(1, MAX_SIDE / Math.max(w, h));
  const c = document.createElement("canvas");
  c.width = Math.round(w * scale);
  c.height = Math.round(h * scale);
  return c;
}

async function filesToPages(files, log) {
  const pages = [];
  for (const file of files) {
    if (isPdf(file)) {
      const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(await file.arrayBuffer()), wasmUrl: WASM_URL });
      const pdf = await loadingTask.promise;
      for (let i = 1; i <= pdf.numPages; i++) {
        log(`Preparing ${file.name}, page ${i} of ${pdf.numPages}…`);
        const page = await pdf.getPage(i);
        const base = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: Math.min(4, MAX_SIDE / Math.max(base.width, base.height)) });
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(viewport.width);
        canvas.height = Math.round(viewport.height);
        await page.render({ canvas, viewport }).promise;
        pages.push({ label: `${file.name} p${i}`, dataUrl: canvas.toDataURL("image/jpeg", 0.9) });
        page.cleanup();
      }
      await loadingTask.destroy();
    } else {
      log(`Preparing ${file.name}…`);
      const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
      const canvas = canvasFor(bmp.width, bmp.height);
      canvas.getContext("2d").drawImage(bmp, 0, 0, canvas.width, canvas.height);
      bmp.close();
      pages.push({ label: file.name, dataUrl: canvas.toDataURL("image/jpeg", 0.9) });
    }
  }
  return pages;
}

// ───────────────────────── Progress log ─────────────────────────
function logLine(text, cls = "") {
  const li = document.createElement("li");
  li.textContent = text;
  if (cls) li.className = cls;
  $("progress").hidden = false;
  $("progress").append(li);
  return (t, c = "") => { li.textContent = t; li.className = c; };
}

// ───────────────────────── Main flow ─────────────────────────
// All pages are sent to Gemini at the same time (each page takes ~1-2 minutes).
async function readPages(indexes) {
  const settings = getSettings();
  const started = Date.now();
  const timer = logLine("");
  let done = 0;
  const tick = setInterval(() => {
    const s = Math.round((Date.now() - started) / 1000);
    timer(`Gemini is reading: ${done} of ${indexes.length} page(s) done - ${s}s`);
  }, 1000);
  let keyRejected = false;
  let quotaUsedUp = false;

  const lines = new Map(indexes.map((i) => [i, logLine(`Page ${i + 1}: waiting…`)]));
  async function readOne(i) {
    const update = lines.get(i);
    update(`Page ${i + 1}: reading…`);
    try {
      state.results[i] = await readPage(state.pages[i].dataUrl, {
        ...settings,
        onRetry: (msg) => update(`Page ${i + 1}: ${msg}`),
      });
      update(`Page ${i + 1}: ${state.results[i].rows.length} rows read ✓ (${state.results[i].model})`, "done");
    } catch (err) {
      state.results[i] = null;
      update(`Page ${i + 1} failed: ${err.message}`, "fail");
      if (err.dailyQuota) quotaUsedUp = true;
      else if (err.fatal && /API key|API_KEY|PERMISSION_DENIED|40[13]/i.test(err.message)) keyRejected = true;
    }
    done++;
  }

  // A few pages at a time: sending all 12 at once trips Gemini's per-minute limit.
  const queue = [...indexes];
  const worker = async () => {
    while (queue.length && !keyRejected && !quotaUsedUp) await readOne(queue.shift());
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL_PAGES, queue.length) }, worker));
  for (const i of queue) lines.get(i)(`Page ${i + 1}: not read (stopped)`, "fail");

  clearInterval(tick);
  timer(`Finished in ${Math.round((Date.now() - started) / 1000)}s`, "done");
  if (quotaUsedUp) {
    openSettings("Today's Gemini limit for this API key is used up. Paste your own Gemini API key below "
      + "(free from aistudio.google.com/apikey), click Save, then click \"Retry failed pages\".");
  } else if (keyRejected) openSettings("Gemini did not accept the API key. Please check it.");
}

$("processBtn").addEventListener("click", async () => {
  if (!getSettings().apiKey) return openSettings("Please enter your Gemini API key first.");
  $("processBtn").disabled = true;
  $("retryBtn").hidden = true;
  $("progress").replaceChildren();
  try {
    const prep = logLine("Preparing pages…");
    state.pages = await filesToPages(state.files, prep);
    prep(`${state.pages.length} page(s) ready ✓`, "done");
    state.results = new Array(state.pages.length).fill(null);
    await readPages(state.pages.map((_, i) => i));
    finish();
  } catch (err) {
    logLine(`Error: ${err.message}`, "fail");
  } finally {
    $("processBtn").disabled = state.files.length === 0;
  }
});

$("retryBtn").addEventListener("click", async () => {
  $("retryBtn").disabled = true;
  await readPages(state.results.map((r, i) => (r ? -1 : i)).filter((i) => i >= 0));
  $("retryBtn").disabled = false;
  finish();
});

function finish() {
  const failed = state.results.filter((r) => !r).length;
  $("retryBtn").hidden = failed === 0;
  if (failed === state.results.length) return;
  state.rows = buildRows(state.results);
  const firstDate = state.rows.find((r) => r.date)?.date || "";
  $("dateAll").value = firstDate;
  $("reviewSection").hidden = false;
  renderTabs();
  showPage(0);
  renderTable();
  $("reviewSection").scrollIntoView({ behavior: "smooth" });
}

// ───────────────────────── Review table ─────────────────────────
function renderTable() {
  const tbody = $("table").tBodies[0];
  tbody.replaceChildren(...state.rows.map((row, i) => {
    const tr = document.createElement("tr");
    tr.dataset.i = i;
    tr.append(roCell(row.page + 1), roCell(row.sr));
    for (const f of EDIT_FIELDS) {
      const td = document.createElement("td");
      td.className = `f-${f}`;
      const input = document.createElement("input");
      input.value = row[f];
      input.dataset.f = f;
      if (TIME_FIELDS.includes(f)) { input.inputMode = "numeric"; input.placeholder = "--:--"; }
      td.append(input);
      tr.append(td);
    }
    const del = document.createElement("button");
    del.type = "button";
    del.className = "del";
    del.title = "Delete row";
    del.textContent = "✕";
    const td = document.createElement("td");
    td.append(del);
    tr.append(td);
    return tr;
  }));
  refreshHighlights();
}

function roCell(text) {
  const td = document.createElement("td");
  td.className = "ro";
  td.textContent = text;
  return td;
}

function refreshHighlights() {
  const problems = liveProblems(state.rows);
  let warnCells = 0;
  $("table").tBodies[0].querySelectorAll("tr").forEach((tr) => {
    const i = Number(tr.dataset.i);
    tr.querySelectorAll("input").forEach((input) => {
      const f = input.dataset.f;
      const warn = state.rows[i].flags.has(f) || problems[i].has(f);
      input.classList.toggle("warn", warn);
      if (warn) warnCells++;
    });
  });
  const total = state.rows.length;
  const present = state.rows.filter((r) => r.day_in || r.night_in).length;
  const night = state.rows.filter((r) => r.night_in).length;
  const failed = state.results.filter((r) => !r).length;
  $("summary").innerHTML = "";
  $("summary").append(
    `${total} employees · ${present} with gate times · ${night} night shift · ${total - present} blank · `,
    Object.assign(document.createElement("span"), {
      className: "warn-chip",
      textContent: `${warnCells} cell${warnCells === 1 ? "" : "s"} to check`,
    }),
    failed ? ` · ⚠ ${failed} page(s) not read - use "Retry failed pages" above` : "",
  );
}

const tbody = $("table").tBodies[0];
tbody.addEventListener("input", (e) => {
  const input = e.target;
  if (!input.dataset.f) return;
  const row = state.rows[Number(input.closest("tr").dataset.i)];
  row[input.dataset.f] = input.value.trim();
});
tbody.addEventListener("change", (e) => {
  const input = e.target;
  const f = input.dataset.f;
  if (!f) return;
  const row = state.rows[Number(input.closest("tr").dataset.i)];
  // Tidy what the person typed: "757" -> "07:57", "3/12/26" -> "03-12-2026"
  const norm = TIME_FIELDS.includes(f) ? normalizeTime(input.value)
    : f === "date" ? normalizeDate(input.value)
    : f === "punch_code" ? normalizePunch(input.value)
    : { value: input.value.trim(), flag: false };
  if (!norm.flag || f === "punch_code") input.value = row[f] = norm.value;
  row.flags.delete(f); // a person has checked this cell
  refreshHighlights();
});
tbody.addEventListener("focusin", (e) => {
  const tr = e.target.closest("tr");
  if (!tr) return;
  tbody.querySelectorAll("tr.active").forEach((r) => r.classList.remove("active"));
  tr.classList.add("active");
  const page = state.rows[Number(tr.dataset.i)].page;
  if (page !== state.activePage) showPage(page);
});
tbody.addEventListener("click", (e) => {
  if (!e.target.classList.contains("del")) return;
  state.rows.splice(Number(e.target.closest("tr").dataset.i), 1);
  renderTable();
});

$("applyDate").addEventListener("click", () => {
  const d = normalizeDate($("dateAll").value);
  if (d.flag) {
    $("dateAll").focus();
    $("dateAll").select();
    return;
  }
  $("dateAll").value = d.value;
  state.rows.forEach((r) => { r.date = d.value; r.flags.delete("date"); });
  renderTable();
});

$("addRow").addEventListener("click", () => {
  const blank = { page: state.activePage, sr: "", flags: new Set() };
  EDIT_FIELDS.forEach((f) => (blank[f] = ""));
  blank.date = normalizeDate($("dateAll").value).value;
  state.rows.push(blank);
  renderTable();
  const last = tbody.lastElementChild;
  last.scrollIntoView({ block: "nearest" });
  last.querySelector('[data-f="department"]').focus();
});

// ───────────────────────── Page viewer ─────────────────────────
function renderTabs() {
  $("pageTabs").replaceChildren(...state.pages.map((p, i) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = `Page ${i + 1}`;
    b.title = p.label;
    b.addEventListener("click", () => showPage(i));
    return b;
  }));
}

function showPage(i) {
  state.activePage = i;
  $("viewerImg").src = state.pages[i]?.dataUrl || "";
  [...$("pageTabs").children].forEach((b, j) => b.classList.toggle("on", i === j));
}

$("viewerImg").addEventListener("click", () => $("viewerBox").classList.toggle("zoom"));

// ───────────────────────── Excel export ─────────────────────────
const COLUMNS = [
  { header: "Date", key: "date", width: 12 },
  { header: "Department", key: "department", width: 16 },
  { header: "Punch Code", key: "punch_code", width: 12 },
  { header: "Name", key: "name", width: 24 },
  { header: "Day Gate In", key: "day_in", width: 12 },
  { header: "Day Gate Out", key: "day_out", width: 13 },
  { header: "Night Gate In", key: "night_in", width: 13 },
  { header: "Night Gate Out", key: "night_out", width: 14 },
];

$("downloadBtn").addEventListener("click", async () => {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Attendance", { views: [{ state: "frozen", ySplit: 1 }] });
  ws.columns = COLUMNS;
  for (const r of state.rows) {
    const out = {};
    COLUMNS.forEach(({ key }) => (out[key] = r[key] || null));
    if (/^\d+$/.test(r.punch_code)) out.punch_code = Number(r.punch_code);
    ws.addRow(out);
  }
  const head = ws.getRow(1);
  head.font = { bold: true, color: { argb: "FFFFFFFF" } };
  head.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1F6F43" } };
  head.alignment = { vertical: "middle", horizontal: "center" };
  ws.eachRow((row, n) => {
    row.eachCell({ includeEmpty: true }, (cell, col) => {
      cell.border = { top: { style: "thin" }, left: { style: "thin" }, bottom: { style: "thin" }, right: { style: "thin" } };
      if (n > 1 && (col === 1 || col === 3 || col >= 5)) cell.alignment = { horizontal: "center" };
    });
  });
  ws.autoFilter = { from: "A1", to: "H1" };

  const buf = await wb.xlsx.writeBuffer();
  const date = state.rows.find((r) => r.date)?.date || new Date().toISOString().slice(0, 10);
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([buf], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  }));
  a.download = `Attendance_${date}.xlsx`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
});
