// Live prices for the Indian indices and MCX bullion.
// Sensex / Nifty come from Groww's public web data and are only accepted when Moneycontrol's
// public feed shows the SAME numbers (two independent sources). Yahoo's BSE feed runs ~15 minutes
// late (it once posted a wrong Sensex close), so it is not used for these figures.
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36";
const GROWW = "https://groww.in";
const MONEYCONTROL = "https://priceapi.moneycontrol.com/pricefeed/notapplicable/inidicesindia/in%3B";
const IDX = { sensex: ["BSE", "SENSEX", "SEN"], nifty: ["NSE", "NIFTY", "NSX"] };

const sleep = ms => new Promise(r => setTimeout(r, ms));
const istDate = d => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(d); // YYYY-MM-DD
const istTime = d => new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d); // HH:MM
const istClock = d => new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).format(d); // HH:MM:SS
const r2 = x => Math.round(x * 100) / 100;
const isNum = x => typeof x === "number" && Number.isFinite(x);

async function retry(label, fn, tries = 4, gap = 4000) {
  for (let i = 1; ; i++) {
    try { return await fn(); }
    catch (e) {
      console.warn(`${label}: attempt ${i} failed:`, e.message, (e.cause && e.cause.code) || "");
      if (i >= tries) throw new Error(`${label}: ${e.message}`);
      await sleep(gap * i);
    }
  }
}
async function get(url, as = "json") {
  const r = await fetch(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(url + " -> HTTP " + r.status);
  return r[as]();
}

// ---------- Sensex / Nifty ----------
async function indexQuote(key) {   // Groww
  const [ex, sym] = IDX[key];
  const q = await retry(key + " live", () => get(`${GROWW}/v1/api/stocks_data/v1/tr_live_indices/exchange/${ex}/segment/CASH/${sym}/latest`), 2, 1500);
  for (const f of ["value", "close", "open", "high", "low", "tsInMillis"])
    if (!isNum(q[f]) || q[f] <= 0) throw new Error(`${key}: bad "${f}" in live data: ${q[f]}`);
  const at = new Date(q.tsInMillis < 1e12 ? q.tsInMillis * 1000 : q.tsInMillis); // the field is really in seconds
  const change = r2(q.value - q.close);
  return { value: r2(q.value), prevClose: r2(q.close), change, percent: r2(change / q.close * 100),
           open: r2(q.open), high: r2(q.high), low: r2(q.low), at };
}
async function checkQuote(key) {   // Moneycontrol: the second opinion
  const j = await get(MONEYCONTROL + IDX[key][2]);
  const d = j && j.data, value = +(d && d.pricecurrent), prevClose = +(d && d.priceprevclose);
  if (!(value > 0) || !(prevClose > 0)) throw new Error(`Moneycontrol ${key}: bad data`);
  const stamp = String(d.lastupd || "");   // "2026-12-09 15:41:03" (IST)
  return { value: r2(value), prevClose: r2(prevClose), day: stamp.slice(0, 10), time: stamp.slice(11, 16) };
}

// Polls until Groww and Moneycontrol agree on both indices, then returns Groww's figures.
//   o.notBefore   HH:MM IST: Groww's own data stamp must be today and at least this late
//   o.final       the CLOSE: the figures must also have stayed identical for o.stableMs, and the clock must be
//                 past o.minClock (HH:MM:SS IST), so a pre-final number can never be posted
//   o.confirm     optional async (figures) => true when a further check (NSE's Nifty) agrees
//   o.maxMs       give up (throw) after this long; o.holidayMs: decide "no trading today" after this long
// Returns null when the market has not traded today (holiday).
async function indexQuotes(today, o) {
  const t0 = Date.now(), tol = o.final ? 0.005 : 0.1;   // allowed gap between the sources: 0.005 points at the close, 0.1 % while trading
  let sig = "", since = 0, note = "";
  for (;;) {
    const keys = ["sensex", "nifty"];
    const [g, m] = await Promise.all([
      Promise.all(keys.map(k => indexQuote(k))).catch(e => { note = e.message; return null; }),
      Promise.all(keys.map(k => checkQuote(k))).catch(e => { note = e.message; return null; }),
    ]);
    if (g) {
      const got = { sensex: g[0], nifty: g[1] };
      const all = [g[0], g[1]];
      if (all.every(x => istDate(x.at) < today)) {
        if (Date.now() - t0 >= o.holidayMs) return null;
        note = "no trading data stamped today yet";
      } else if (!all.every(x => istDate(x.at) === today && istTime(x.at) >= o.notBefore)) {
        note = `data stamped ${all.map(x => istDate(x.at) + " " + istTime(x.at)).join(" / ")}`;
      } else if (!m) {
        note = note || "second source unavailable";
      } else {
        const ref = { sensex: m[0], nifty: m[1] };
        // Moneycontrol must itself be stamped today and not older than the Groww gate (no stale "confirmation")
        const mcFresh = keys.every(k => ref[k].day === today && ref[k].time >= o.notBefore);
        const agree = mcFresh && keys.every(k => {
          const pct = Math.abs(got[k].value - ref[k].value);
          return (o.final ? pct <= tol : pct <= got[k].value * tol / 100) && Math.abs(got[k].prevClose - ref[k].prevClose) < 0.01;
        });
        const s = keys.map(k => got[k].value).join("/");
        if (agree) { if (s !== sig) { sig = s; since = Date.now(); } } else { sig = ""; }
        const steady = !o.final || (agree && Date.now() - since >= o.stableMs && istClock(process.env.TEST_NOW ? new Date(process.env.TEST_NOW) : new Date()) >= o.minClock);
        if (!mcFresh) note = `Moneycontrol stamped ${ref.sensex.day} ${ref.sensex.time}, not fresh yet`;
        else if (!agree) note = `sources disagree: Groww ${keys.map(k => got[k].value)} vs Moneycontrol ${keys.map(k => ref[k].value)}`;
        else if (!steady) note = `agreed on ${s}, waiting for it to settle`;
        else if (o.confirm && !(await o.confirm(got))) note = "extra confirmation (NSE) not matching yet";
        else { console.log(`Indices confirmed by two sources at ${istClock(new Date())} IST: ${s}`); return got; }
      }
    }
    if (Date.now() - t0 >= o.maxMs) throw new Error("Index prices not confirmed - nothing posted (" + note + ")");
    console.log(`[${istClock(new Date())}] indices not ready: ${note}`);
    await sleep(o.gap || 10000);
  }
}

// Today's 15-minute line for the close chart. Ends on the official value.
async function intradayLine(key, quote, today, open = "09:15", close = "15:30") {
  const mins = t => +t.slice(0, 2) * 60 + +t.slice(3);
  const need = Math.max(2, Math.floor((mins(close) - mins(open)) / 15 * 0.8));   // 20 points on a normal day
  const [ex, sym] = IDX[key];
  return retry(key + " chart", async () => {
    const j = await get(`${GROWW}/v1/api/charting_service/v2/chart/delayed/exchange/${ex}/segment/CASH/${sym}/daily?intervalInMinutes=15&minimal=true`);
    const rows = (j.candles || []).map(([t, v]) => ({ at: new Date(t * 1000), v }))
      .filter(r => isNum(r.v) && istDate(r.at) === today && istTime(r.at) >= open && istTime(r.at) <= close);
    if (rows.length < need || mins(istTime(rows[rows.length - 1].at)) < mins(close) - 30) throw new Error("intraday chart is incomplete (" + rows.length + " points)");
    return [quote.open, ...rows.map(r => r2(r.v)), quote.value];
  }, 3, 2000);
}

// ---------- MCX gold / silver (rupees) ----------
async function pageData(url) {
  const html = await get(url, "text");
  const m = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (!m) throw new Error("page data not found at " + url);
  return JSON.parse(m[1]).props.pageProps.staticData;
}

// The live price of the CURRENT-MONTH (front, nearest-expiry) MCX future. Never a later month.
async function mcxPrice(asset, unit, now, maxAgeMin = 20) {
  const today = istDate(now);
  return retry("MCX " + asset, async () => {
    const list = (await pageData(`${GROWW}/commodities/filter?asset=${asset}`)).nameAndDetailsMap[asset] || [];
    const front = list.filter(c => c.symbol === asset && c.exchange === "MCX" && c.instrumentType === "FUTURE" && c.expiryDate >= today)
      .sort((a, b) => a.expiryDate.localeCompare(b.expiryDate))[0];
    if (!front) throw new Error("no open contracts listed");
    const s = await pageData(`${GROWW}/commodities/futures/${front.searchId}`);
    if (!s.contractDetails || s.contractDetails.contractId !== front.contractId) throw new Error("wrong contract page for " + front.contractId);
    const q = s.livePriceDetails;
    for (const f of ["ltp", "close", "tsInMillis"])
      if (!isNum(q[f]) || q[f] <= 0) throw new Error(`bad "${f}" in live data: ${q[f]}`);
    const at = new Date(q.tsInMillis < 1e12 ? q.tsInMillis * 1000 : q.tsInMillis);
    if (!process.env.TEST_NOW && (now - at) / 60000 > maxAgeMin) throw new Error(`price is stale (${istDate(at)} ${istTime(at)} IST)`);
    const change = r2(q.ltp - q.close), percent = r2(change / q.close * 100);
    if (Math.abs(percent) > 20) throw new Error("implausible move: " + percent + "%");
    const month = new Intl.DateTimeFormat("en-US", { month: "short", timeZone: "UTC" }).format(new Date(front.expiryDate + "T00:00:00Z")).toUpperCase();
    console.log(`MCX ${asset}: ${front.contractId} ${q.ltp} (prev ${q.close}) @ ${istDate(at)} ${istTime(at)}`);
    return { value: q.ltp, change, percent, unit: `${unit} · MCX ${month}` };
  }, 3, 2000);
}

module.exports = { indexQuotes, intradayLine, mcxPrice, retry, get, istDate, istTime, istClock, sleep, r2 };
