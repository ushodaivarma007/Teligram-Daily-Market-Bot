// Builds the data file for a template from live data. NEVER invents numbers:
// if anything is missing it throws, so nothing wrong gets posted.
// Usage: node fetch-data.js open|close [--check]
const fs = require("fs"), path = require("path"), cfg = require("./config");
const live = require("./live");
const { mins, hhmm } = require("./sessions");
// Market timings of the day (the workflow passes special-session timings)
const OPEN = process.env.OPEN_TIME || "09:15", CLOSE = process.env.CLOSE_TIME || "15:30";
const AFTER = hhmm(mins(CLOSE) + 10), NORMAL = CLOSE === "15:30";
const label = t => { const m = mins(t), h = Math.floor(m / 60); return `${h % 12 || 12}:${String(m % 60).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`; };
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36";
const IST = { timeZone: "Asia/Kolkata" };
const NSE_FINAL_STAMP = NORMAL ? AFTER : CLOSE, MIN_CLOCK = AFTER + ":30", NSE_GIVE_UP = hhmm(mins(CLOSE) + 14) + ":00"; // close gate: NSE data stamp, and earliest clock time (IST) to accept the close
const istDate = d => new Intl.DateTimeFormat("en-CA", IST).format(d); // YYYY-MM-DD
const getJSON = async (url, headers = {}) => {
  const r = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json", ...headers }, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(url + " -> HTTP " + r.status);
  return r.json();
};
async function yahoo(sym, range, interval) {
  const u = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?range=${range}&interval=${interval}`;
  const j = await getJSON(u), res = j.chart && j.chart.result && j.chart.result[0];
  if (!res) throw new Error("no Yahoo data for " + sym);
  const q = res.indicators.quote[0], ts = res.timestamp || [];
  const rows = ts.map((t, i) => ({ t: t * 1000, o: q.open[i], h: q.high[i], l: q.low[i], c: q.close[i] })).filter(r => r.c != null);
  return { meta: res.meta, rows };
}
const r2 = x => Math.round(x * 100) / 100;

// NSE drops connections now and then, so retry. The homepage cookie is optional:
// a failed homepage request must not stop the data request.
// Returns { rows: {INDEX NAME: row}, time: "HH:MM" (NSE's own data stamp) } or null.
async function nseIndices(today, attempts = 4) {
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      let cookie = "";
      if (attempt % 2 === 0) {
        try {
          const h = await fetch("https://www.nseindia.com/", { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(15000) });
          cookie = (h.headers.getSetCookie ? h.headers.getSetCookie() : []).map(c => c.split(";")[0]).join("; ");
        } catch (e) { console.warn("NSE homepage failed:", e.message); }
      }
      const j = await getJSON("https://www.nseindia.com/api/allIndices", { Referer: "https://www.nseindia.com/", ...(cookie ? { Cookie: cookie } : {}) });
      // Never accept another day's numbers. NSE timestamps look like "08-Dec-2026 15:40".
      const stamp = new Date(String(j.timestamp).slice(0, 11).replace(/-/g, " ") + " 12:00 GMT+0530");
      if (Number.isNaN(stamp.getTime()) || istDate(stamp) !== today) throw new Error("NSE data is not from today: " + j.timestamp);
      return { rows: Object.fromEntries(j.data.map(d => [d.index.toUpperCase(), d])), time: String(j.timestamp).slice(12, 17) };
    } catch (e) {
      console.warn(`NSE feed attempt ${attempt} failed:`, e.message, (e.cause && e.cause.code) || "");
      if (attempt < attempts) await new Promise(r => setTimeout(r, 3000 * attempt));
    }
  }
  return null;
}

(async () => {
  const mode = process.argv[2], check = process.argv.includes("--check");
  if (!["open", "close"].includes(mode)) throw new Error("mode must be open|close");
  // TEST_NOW lets a past trading day be re-checked by hand; the workflow never sets it.
  const now = process.env.TEST_NOW ? new Date(process.env.TEST_NOW) : new Date(), today = istDate(now);

  // A scheduled start can be hours late: never post afternoon prices as the "Market Open"
  if (mode === "open" && process.env.DRY === "false" && mins(live.istTime(now)) > mins(OPEN) + 30)
    throw new Error(`GitHub started this too late (${live.istTime(now)} IST) - Market Open not posted`);

  // --- Sensex / Nifty: two sources must agree; holiday if nothing traded today ---
  // CLOSE: starts at 3:40 PM (the closing auction ends then), accepts the figures only once they are
  // final (identical for 30 s, after 3:40:30 PM, and NSE's own Nifty matches), then posts at once.
  let nse = null;
  const confirm = mode === "close" ? async g => {
    nse = await nseIndices(today, 1);
    // NSE unreachable from this server: after 4 minutes the two other sources agreeing is enough
    if (!nse) return live.istClock(new Date()) >= NSE_GIVE_UP;
    const n = nse.rows["NIFTY 50"];
    return !!n && nse.time >= NSE_FINAL_STAMP && Math.abs(n.last - g.nifty.value) < 0.05;
  } : undefined;
  const idx = await live.indexQuotes(today, mode === "close"
    ? { notBefore: CLOSE, final: true, minClock: MIN_CLOCK, stableMs: 30000, confirm, maxMs: 17 * 60000, holidayMs: 60000, gap: 10000 }
    : { notBefore: hhmm(mins(OPEN) - 7), final: false, maxMs: 10 * 60000, holidayMs: 5 * 60000, gap: 10000 });
  if (!idx) { console.log(`HOLIDAY_OR_NO_TRADING (no trading on ${today})`); fs.writeFileSync("skip.flag", "holiday"); return; }
  const at = process.env.TEST_NOW ? now : new Date(); // the moment the figures were confirmed
  if (!nse) nse = await nseIndices(today, 2);
  if (!nse) { console.warn("NSE unreachable - sectors fall back to Yahoo"); nse = { rows: {}, time: "" }; }

  // Everything else is fetched at the same time, so the post goes out quickly.
  const prevDayP = (async () => {   // date of the previous session, for the label; shown only if that day's close agrees
    try {
      const u = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(cfg.indices.nifty.yahoo)}?range=10d&interval=1d`;
      const res = (await live.retry("previous day", () => getJSON(u), 2, 1500)).chart.result[0], close = res.indicators.quote[0].close;
      const i = res.timestamp.map(t => istDate(new Date(t * 1000))).reduce((a, d, n) => (d < today ? n : a), -1);
      if (i >= 0 && close[i] != null && Math.abs(close[i] / idx.nifty.prevClose - 1) < 0.0005)
        return new Intl.DateTimeFormat("en-GB", { ...IST, weekday: "long", day: "numeric", month: "long" }).format(new Date(res.timestamp[i] * 1000)).replace(",", "");
      console.warn("previous-day date could not be confirmed");
    } catch (e) { console.warn(e.message); }
    return "Last session";
  })();
  const build = async k => {
    const q = idx[k], out = { value: q.value, change: q.change, percent: q.percent, open: q.open };
    if (mode === "close") { out.high = q.high; out.low = q.low; out.spark = await live.intradayLine(k, q, today, OPEN, CLOSE); }
    return out;
  };
  const extraP = mode === "open"
    ? Promise.all(["dowjones", "nasdaq"].map(async k => {
        const d = await yahoo(cfg.indices[k].yahoo, "5d", "1d"), rr = d.rows, v = r2(rr[rr.length - 1].c), p = rr[rr.length - 2].c;
        return [k, { value: v, change: r2(v - p), percent: r2((v / p - 1) * 100) }];
      }))
    // Gold & silver: the MCX current-month future in rupees. Never US dollars.
    : Promise.all([live.mcxPrice("GOLD", "\u20b9/10g", at), live.mcxPrice("SILVER", "\u20b9/kg", at)]).then(([gold, silver]) => [["gold", gold], ["silver", silver]]);
  const [sx, nf, prevDay, extra] = await Promise.all([build("sensex"), build("nifty"), prevDayP, extraP]);

  const fmt = (o) => new Intl.DateTimeFormat("en-GB", { ...IST, ...o }).format(now);
  // Fixed labels: the open is fetched at 9:12 (pre-open prices) and posted at 9:15; the close is the official 3:40 PM
  const timeStr = label(mode === "close" ? AFTER : OPEN);

  // --- sectors: NSE first, Yahoo second; any gap = abort (no fake zeros) ---
  const sectors = {}, missing = [];
  for (const [name, s] of Object.entries(cfg.sectors)) {
    let pct = null;
    const d = nse.rows[(s.nse || "").toUpperCase()];
    if (d && d.percentChange != null) pct = +d.percentChange;
    else if (s.yahoo) { try { const y = await yahoo(s.yahoo, "5d", "1d"); const rr = y.rows; if (rr.length >= 2 && istDate(new Date(rr[rr.length - 1].t)) === today) pct = (rr[rr.length - 1].c / rr[rr.length - 2].c - 1) * 100; } catch (e) {} }
    if (pct == null || Number.isNaN(pct)) missing.push(name); else sectors[name] = r2(pct);
  }
  if (missing.length) throw new Error("No data for sectors: " + missing.join(", ") + " \u2014 fix config.js");

  // A late (catch-up) close keeps the 3:40 index figures, but MCX is still trading: say when gold/silver were read
  const readAt = live.istTime(at);
  const lateNote = mode === "close" && mins(readAt) > mins(AFTER) + 15 ? `Gold, Silver: ${label(readAt)}. ` : "";

  const data = {
    date: fmt({ day: "2-digit", month: "short", year: "numeric" }).toUpperCase().replace(/,/g, ""),
    time: timeStr + " IST",
    session: { open: label(OPEN).slice(0, -3), close: label(CLOSE).slice(0, -3) },
    sensex: sx, nifty: nf, sectors,
    previousClose: { day: prevDay, sensex: idx.sensex.prevClose, nifty: idx.nifty.prevClose },
    source: mode === "close" ? lateNote + "Source: NSE, BSE, MCX." : "Source: NSE, BSE.",
    disclaimer: "Educational information only. Not investment advice or a recommendation. I am not a SEBI-registered Investment Adviser or Research Analyst. Data may be delayed; verify on NSE/BSE.",
    brand: "RUPAYI TELUGU",
    showUS: true,
  };
  for (const [k, v] of extra) data[k] = v;
  if (mode === "close") for (const k of ["gold", "silver"]) if (!String(data[k].unit).startsWith("\u20b9")) throw new Error(k + " is not an MCX rupee price - nothing posted");

  const file = path.join(__dirname, mode === "open" ? "data.js" : "data-close.js");
  if (!check) fs.writeFileSync(file, "const MARKET_DATA = " + JSON.stringify(data, null, 2) + ";\n");
  console.log(JSON.stringify(data, null, 2).slice(0, 1500));
})().catch(e => { console.error("::error title=Market post failed::" + e.message); process.exit(1); });
