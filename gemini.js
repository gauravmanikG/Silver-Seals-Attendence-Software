// Sends one page image to Gemini and returns { date, rows: [...] }.

const ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/models";

const PROMPT = `This image is one page of a company attendance register titled "Attendence Record". It is a printed table; the entry/exit times (and sometimes punch codes) are handwritten in pen. The photo may be tilted, curled or have shadows.

Table columns from left to right:
Sr. | Department | Payroll Code | Employee | Father's Name/Husband Name | Image (photo) | Punch Code | Gate In | Gate Out | Gate In | Gate Out | Remarks

Return one entry in "rows" for EVERY numbered employee row on the page, top to bottom, including rows where nothing is handwritten. Do not include the header row and do not invent rows.

For each row:
- sr: the number in the "Sr." column.
- department: text in the "Department" column, as printed (e.g. "PACKING").
- name: the "Employee" column. NOT the Father's/Husband's name.
- punch_code: the number in the "Punch Code" column - the narrow column just right of the photo and just left of the first "Gate In". It may be printed or handwritten. Do NOT use the "Payroll Code" column. Ignore tick marks, dashes or lines drawn next to or over the number. Digits only.
- day_in / day_out: the FIRST "Gate In" and "Gate Out" columns (day shift).
- night_in / night_out: the SECOND "Gate In" and "Gate Out" columns (night shift).
  Times are 24-hour clock; return them as HH:MM (e.g. "07:57", "19:30", "02:00"). The separator may be written as ":" or "." or be missing. Morning hours start with 0 - a handwritten 0 often looks like a 6, so "67:57" is really "07:57" and "68.10" is "08:10". Hours are never above 23.
  Handwriting often spills over the column lines: decide which column a time belongs to by where it STARTS. If a cell is empty, return null. Never copy a time from another row.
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

const RETRY_STATUS = new Set([429, 500, 502, 503, 504]);
const RETRY_WAIT_MS = [4000, 10000, 20000];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function readPage(dataUrl, { apiKey, model, onRetry }) {
  const [meta, base64] = dataUrl.split(",");
  const mimeType = meta.slice(5, meta.indexOf(";"));
  const modelId = model.replace(/^models\//, "").trim();

  const body = JSON.stringify({
    contents: [{ role: "user", parts: [{ inlineData: { mimeType, data: base64 } }, { text: PROMPT }] }],
    generationConfig: { responseMimeType: "application/json", responseSchema: SCHEMA },
  });

  for (let attempt = 0; ; attempt++) {
    let res, data;
    try {
      res = await fetch(`${ENDPOINT}/${encodeURIComponent(modelId)}:generateContent`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
        body,
      });
      data = await res.json().catch(() => ({}));
    } catch (err) {
      if (attempt < RETRY_WAIT_MS.length) {
        onRetry?.(`Network problem, retrying…`);
        await sleep(RETRY_WAIT_MS[attempt]);
        continue;
      }
      throw new Error(`Could not reach Gemini (${err.message}). Check your internet connection.`);
    }

    if (!res.ok) {
      const msg = data?.error?.message || res.statusText || "Unknown error";
      // Daily quota used up: retrying won't help until tomorrow, so stop at once.
      const quotaIds = (data?.error?.details || []).flatMap((d) => d.violations || []).map((v) => v.quotaId || "");
      if (res.status === 429 && (quotaIds.some((id) => /PerDay/i.test(id)) || /per day|daily/i.test(msg))) {
        const err = new Error("Today's Gemini limit for this API key is used up.");
        err.dailyQuota = true;
        throw err;
      }
      if (RETRY_STATUS.has(res.status) && attempt < RETRY_WAIT_MS.length) {
        onRetry?.(`Gemini is busy (${res.status}), retrying in ${RETRY_WAIT_MS[attempt] / 1000}s…`);
        await sleep(RETRY_WAIT_MS[attempt]);
        continue;
      }
      throw new Error(`Gemini error ${res.status}: ${msg}`);
    }

    const candidate = data.candidates?.[0];
    if (!candidate) {
      const reason = data.promptFeedback?.blockReason;
      throw new Error(reason ? `Gemini refused the page (${reason}).` : "Gemini returned no answer.");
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
      if (attempt < RETRY_WAIT_MS.length) {
        onRetry?.(`Gemini's answer was incomplete (${candidate.finishReason || "bad JSON"}), retrying…`);
        await sleep(RETRY_WAIT_MS[0]);
        continue;
      }
      throw new Error(`Could not understand Gemini's answer (${candidate.finishReason || "bad JSON"}).`);
    }
  }
}
