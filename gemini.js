// Sends one page image to Gemini and returns { date, rows: [...] }.

const ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/models";

const PROMPT = `This image is one page of a company attendance register titled "Attendence Record". It is a printed table; the entry/exit times (and sometimes punch codes) are handwritten in pen. The photo may be tilted, curled or have shadows.

Table columns from left to right:
Sr. | Department | Payroll Code | Employee | Father's Name/Husband Name | Image (photo) | Punch Code | Gate In | Gate Out | Gate In | Gate Out | Remarks

Return one entry in "rows" for EVERY employee row on the page, top to bottom, including rows where nothing is handwritten. Do not include the header row and do not invent rows.

HANDWRITING MATTERS MOST - never skip handwritten content:
- Rows written entirely by hand (for example extra employees added in pen below the printed rows, in empty rows, or in the margin) MUST be included as rows too. For them use the handwritten department / name / punch code; sr may be null.
- If a printed value (name, punch code, department) is crossed out and a handwritten value is written next to it, use the handwritten value.
- Read every pen mark in the Gate In / Gate Out columns, even if it is faint, small, overwritten, slanted or partly outside its cell.

For each row:
- sr: the number in the "Sr." column.
- department: text in the "Department" column, as printed (e.g. "PACKING").
- name: the "Employee" column. NOT the Father's/Husband's name.
- punch_code: the number in the "Punch Code" column - the narrow column just right of the photo and just left of the first "Gate In". It may be printed or handwritten. Do NOT use the "Payroll Code" column. Ignore tick marks, dashes or lines drawn next to or over the number. Digits only.
  Pen tick marks (✓) are often drawn right on top of the FIRST digit of the punch code: the digit under the tick still counts, so look closely at where the number starts and do not drop or change that digit. Punch codes are usually 3 or 4 digits.
- day_in / day_out: the FIRST "Gate In" and "Gate Out" columns (day shift).
- night_in / night_out: the SECOND "Gate In" and "Gate Out" columns (night shift).
  Times are 24-hour clock; return them as HH:MM (e.g. "07:57", "19:30", "02:00"). The separator may be written as ":" or "." or be missing. Morning hours start with 0 - a handwritten 0 often looks like a 6, so "67:57" is really "07:57" and "68.10" is "08:10". Hours are never above 23.
  Handwriting often spills over the column lines: decide which column a time belongs to by where it STARTS. Return null ONLY if the cell is truly empty. If something is written but hard to read, return your best reading and list that field in "uncertain" - never drop it. Never copy a time from another row.
- uncertain: list the field names (from: punch_code, name, department, day_in, day_out, night_in, night_out) whose value you could not read confidently. Empty list if everything is clear.

date: the handwritten date in the "Date :" box at the top right, written as day month year (e.g. "03 12 26" means 3 December 2026). Return it as DD-MM-YYYY with a 4-digit year. null if it is not written.`;

const str = (description) => ({ type: "STRING", nullable: true, description });

const ROW_FIELDS = ["sr", "department", "punch_code", "name", "day_in", "day_out", "night_in", "night_out", "uncertain"];

const SCHEMA = {
  type: "OBJECT",
  properties: {
    date: str("Handwritten page date as DD-MM-YYYY, or null"),
    rows: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          sr: { type: "INTEGER", nullable: true, description: "Sr. number" },
          department: str("Department"),
          punch_code: str("Punch Code (digits only)"),
          name: str("Employee name"),
          day_in: str("First Gate In, HH:MM or null"),
          day_out: str("First Gate Out, HH:MM or null"),
          night_in: str("Second Gate In (night shift), HH:MM or null"),
          night_out: str("Second Gate Out (night shift), HH:MM or null"),
          uncertain: { type: "ARRAY", items: { type: "STRING" }, description: "Field names read with low confidence" },
        },
        required: ROW_FIELDS,
        propertyOrdering: ROW_FIELDS,
      },
    },
  },
  required: ["date", "rows"],
  propertyOrdering: ["date", "rows"],
};

// Tried in this order after the model chosen in config/Settings. Each model has its own
// daily free-tier limit and its own "high demand" state, so switching is usually faster
// than waiting.
export const FALLBACK_MODELS = [
  "gemini-flash-lite-latest",
  "gemini-flash-latest",
  "gemini-2.5-flash",
  "gemini-2.5-flash-lite",
];

const BUSY_STATUS = new Set([500, 502, 503, 504]);
const BUSY_WAIT_MS = [3000, 6000];        // short waits on "high demand", then next model
const PER_MINUTE_WAIT_MS = [15000, 30000]; // 429 per-minute limit: waiting does help
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const fail = (message, props = {}) => Object.assign(new Error(message), props);

/** Reads one page. Returns { date, rows, model } (model = the one that answered). */
export async function readPage(dataUrl, { apiKey, model, onRetry }) {
  const [meta, base64] = dataUrl.split(",");
  const mimeType = meta.slice(5, meta.indexOf(";"));
  const body = JSON.stringify({
    contents: [{ role: "user", parts: [{ inlineData: { mimeType, data: base64 } }, { text: PROMPT }] }],
    generationConfig: { responseMimeType: "application/json", responseSchema: SCHEMA },
  });

  const models = [...new Set([model, ...FALLBACK_MODELS].map((m) => (m || "").replace(/^models\//, "").trim()).filter(Boolean))];
  let lastErr;
  let allDaily = true;
  for (let i = 0; i < models.length; i++) {
    try {
      const result = await askModel(models[i], body, apiKey, onRetry);
      return { ...result, model: models[i] };
    } catch (err) {
      if (err.fatal) throw err; // e.g. wrong API key: another model won't help
      lastErr = err;
      if (!err.dailyQuota) allDaily = false;
      const next = models[i + 1];
      if (next) onRetry?.(`${models[i]} ${err.dailyQuota ? "has no requests left today" : "is busy"} - switching to ${next}…`);
    }
  }
  if (allDaily) throw fail("Today's Gemini limit for this API key is used up.", { dailyQuota: true });
  throw lastErr;
}

async function askModel(modelId, body, apiKey, onRetry) {
  let busy = 0, perMinute = 0, badAnswer = 0, network = 0;
  for (;;) {
    let res, data;
    try {
      res = await fetch(`${ENDPOINT}/${encodeURIComponent(modelId)}:generateContent`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
        body,
      });
      data = await res.json().catch(() => ({}));
    } catch (err) {
      if (network++ < 2) {
        onRetry?.("Network problem, retrying…");
        await sleep(3000);
        continue;
      }
      throw fail(`Could not reach Gemini (${err.message}). Check your internet connection.`, { fatal: true });
    }

    if (!res.ok) {
      const msg = data?.error?.message || res.statusText || "Unknown error";
      if (res.status === 429) {
        const quotaIds = (data?.error?.details || []).flatMap((d) => d.violations || []).map((v) => v.quotaId || "");
        if (quotaIds.some((id) => /PerDay/i.test(id)) || /per day|daily/i.test(msg)) {
          throw fail(`${modelId}: daily limit used up`, { dailyQuota: true });
        }
        if (perMinute < PER_MINUTE_WAIT_MS.length) {
          onRetry?.(`Too many requests this minute, waiting ${PER_MINUTE_WAIT_MS[perMinute] / 1000}s…`);
          await sleep(PER_MINUTE_WAIT_MS[perMinute++]);
          continue;
        }
        throw fail(`${modelId}: too many requests`);
      }
      if (BUSY_STATUS.has(res.status)) {
        if (busy < BUSY_WAIT_MS.length) {
          onRetry?.(`${modelId} is busy, retrying in ${BUSY_WAIT_MS[busy] / 1000}s…`);
          await sleep(BUSY_WAIT_MS[busy++]);
          continue;
        }
        throw fail(`Gemini is busy right now (${res.status}). Please try again in a few minutes.`);
      }
      if (res.status === 401 || res.status === 403 || /API key/i.test(msg)) {
        throw fail(`Gemini error ${res.status}: ${msg}`, { fatal: true });
      }
      throw fail(`Gemini error ${res.status} (${modelId}): ${msg}`); // e.g. model not available: try next
    }

    const candidate = data.candidates?.[0];
    if (!candidate) {
      const reason = data.promptFeedback?.blockReason;
      throw fail(reason ? `Gemini refused the page (${reason}).` : "Gemini returned no answer.");
    }
    const text = (candidate.content?.parts || [])
      .filter((p) => typeof p.text === "string" && !p.thought)
      .map((p) => p.text)
      .join("")
      .trim()
      .replace(/^```(?:json)?\s*|\s*```$/g, "");
    try {
      const parsed = JSON.parse(text);
      if (!Array.isArray(parsed.rows)) throw new Error("no rows");
      return parsed;
    } catch {
      if (badAnswer++ < 1) {
        onRetry?.(`Answer was incomplete (${candidate.finishReason || "bad JSON"}), asking again…`);
        continue;
      }
      throw fail(`Could not understand Gemini's answer (${candidate.finishReason || "bad JSON"}).`);
    }
  }
}
