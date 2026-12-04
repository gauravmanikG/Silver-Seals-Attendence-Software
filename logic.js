// Pure data helpers: clean up what Gemini returns and find cells a person should check.

export const TIME_FIELDS = ["day_in", "day_out", "night_in", "night_out"];
export const EDIT_FIELDS = ["date", "department", "punch_code", "name", ...TIME_FIELDS];

const EMPTY = /^(null|none|nil|n\/a|-+|—)$/i;
const pad = (n) => String(n).padStart(2, "0");

/** "7.57" / "0757" / "67:57" -> "07:57". flag = value was guessed/fixed or is unreadable. */
export function normalizeTime(raw) {
  const s = raw == null ? "" : String(raw).trim();
  if (!s || EMPTY.test(s)) return { value: "", flag: false };

  const parts = s.split(/[^0-9]+/).filter(Boolean);
  let h, m;
  if (parts.length === 2) [h, m] = parts;
  else if (parts.length === 1 && (parts[0].length === 3 || parts[0].length === 4)) {
    h = parts[0].slice(0, -2);
    m = parts[0].slice(-2);
  } else return { value: s, flag: true };

  if (h.length > 2 || m.length !== 2) return { value: s, flag: true };
  let hour = Number(h);
  const min = Number(m);
  let flag = false;
  // A handwritten leading 0 is often read as 6/8/9: "67:57" -> "07:57"
  if (hour > 23 && h.length === 2) {
    hour = Number(h[1]);
    flag = true;
  }
  if (hour > 23 || min > 59) return { value: s, flag: true };
  return { value: `${pad(hour)}:${pad(min)}`, flag };
}

/** "03 12 26" / "3/12/2026" / "03-12-2026" -> "03-12-2026". */
export function normalizeDate(raw) {
  const s = raw == null ? "" : String(raw).trim();
  if (!s || EMPTY.test(s)) return { value: "", flag: true };
  const parts = s.split(/[^0-9]+/).filter(Boolean);
  if (parts.length !== 3) return { value: s, flag: true };
  let [d, mo, y] = parts.map(Number);
  if (parts[2].length === 2) y += 2000;
  if (d < 1 || d > 31 || mo < 1 || mo > 12 || y < 2000 || y > 2100) return { value: s, flag: true };
  return { value: `${pad(d)}-${pad(mo)}-${y}`, flag: false };
}

export function normalizePunch(raw) {
  const s = raw == null ? "" : String(raw).trim();
  if (!s || EMPTY.test(s)) return { value: "", flag: true };
  const digits = s.replace(/\D/g, "");
  return { value: digits || s, flag: !digits || digits !== s.replace(/\s/g, "") };
}

const clean = (v) => (v == null || EMPTY.test(String(v).trim()) ? "" : String(v).trim());

/**
 * results: array (one per page) of Gemini answers { date, rows }, or null for a page that failed.
 * Returns flat table rows: { page, sr, date, department, punch_code, name, day_in, ..., flags:Set }.
 */
export function buildRows(results) {
  // Pages without a readable date take the most common date of the other pages.
  const dates = results.map((r) => (r ? normalizeDate(r.date) : { value: "", flag: true }));
  const counts = {};
  dates.filter((d) => !d.flag).forEach((d) => (counts[d.value] = (counts[d.value] || 0) + 1));
  const commonDate = Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0] || "";

  const rows = [];
  results.forEach((result, page) => {
    if (!result) return;
    const pageDate = dates[page].flag ? { value: commonDate, flag: true } : dates[page];
    const pageRows = [...result.rows].sort((a, b) => (a.sr ?? 1e9) - (b.sr ?? 1e9));
    for (const r of pageRows) {
      const flags = new Set();
      const row = { page, sr: r.sr ?? "", date: pageDate.value };
      if (pageDate.flag) flags.add("date");

      row.department = clean(r.department);
      row.name = clean(r.name);
      const punch = normalizePunch(r.punch_code);
      row.punch_code = punch.value;
      if (punch.flag) flags.add("punch_code");

      for (const f of TIME_FIELDS) {
        const t = normalizeTime(r[f]);
        row[f] = t.value;
        if (t.flag) flags.add(f);
      }
      for (const f of r.uncertain || []) if (EDIT_FIELDS.includes(f)) flags.add(f);

      row.flags = flags;
      rows.push(row);
    }
  });
  return rows;
}

/** Problems that can be detected from the values alone (re-checked after every edit). */
export function liveProblems(rows) {
  const punchCount = {};
  rows.forEach((r) => r.punch_code && (punchCount[r.punch_code] = (punchCount[r.punch_code] || 0) + 1));

  return rows.map((r) => {
    const p = new Set();
    if (!/^\d{2}-\d{2}-\d{4}$/.test(r.date)) p.add("date");
    if (!r.department) p.add("department");
    if (!r.name) p.add("name");
    if (!/^\d+$/.test(r.punch_code) || punchCount[r.punch_code] > 1) p.add("punch_code");
    for (const f of TIME_FIELDS) if (r[f] && !/^([01]\d|2[0-3]):[0-5]\d$/.test(r[f])) p.add(f);
    // Half-filled shift: in without out, or out without in
    if (!!r.day_in !== !!r.day_out) p.add(r.day_in ? "day_out" : "day_in");
    if (!!r.night_in !== !!r.night_out) p.add(r.night_in ? "night_out" : "night_in");
    return p;
  });
}
