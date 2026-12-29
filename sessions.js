// Which posts does this scheduled start handle today, and at what market timings?
// Special sessions (weekends, Muhurat trading ...) are listed in sessions.json, for example:
//   [{ "date": "2027-11-09", "open": "18:00", "close": "19:00", "note": "Muhurat (check the exchange circular)" }]
// Leave out "open"/"close" for a special day with the normal 09:15 - 15:30 timings.
// Workflow use: node sessions.js <auto | open | close>
const fs = require("fs"), path = require("path");
const WAIT_LIMIT = 330;   // a job may wait at most this many minutes for its fetch time
const OPEN_LATE = 30;     // the Market Open is never posted later than this after the opening
const mins = t => { const [h, m] = t.split(":").map(Number); return h * 60 + m; };
const hhmm = n => String(Math.floor(n / 60)).padStart(2, "0") + ":" + String(n % 60).padStart(2, "0");

function session(date, list) {
  const s = list.find(x => x.date === date);
  const day = new Date(date + "T12:00:00Z").getUTCDay(), weekend = day === 0 || day === 6;
  const open = (s && s.open) || "09:15", close = (s && s.close) || "15:30";
  for (const t of [open, close]) if (!/^\d\d:\d\d$/.test(t)) throw new Error("bad time in sessions.json: " + t);
  if (mins(open) < mins("09:00") || mins(open) > mins("19:00") || mins(close) <= mins(open) || mins(close) > mins("20:00"))
    throw new Error(`sessions.json ${date}: open must be 09:00-19:00 and close after it, up to 20:00`);
  return { trading: !!s || !weekend, special: !!s, open, close };
}

// minute of day when the data is fetched: 3 min before the open, 10 min after the close
const fetchAt = (mode, s) => hhmm(mode === "open" ? mins(s.open) - 3 : mins(s.close) + 10);
// What a start at minute "now" can still do today. Whether it was already posted is checked by the workflow.
const modesFor = (now, s) => !s.trading ? [] : ["open", "close"].filter(m =>
  now >= mins(fetchAt(m, s)) - WAIT_LIMIT && (m === "close" || now <= mins(s.open) + OPEN_LATE));

module.exports = { session, fetchAt, modesFor, mins, hhmm };

if (require.main === module) {
  const arg = process.argv[2];
  const now = process.env.TEST_NOW ? new Date(process.env.TEST_NOW) : new Date();
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(now);
  const s = session(today, JSON.parse(fs.readFileSync(path.join(__dirname, "sessions.json"), "utf8")));
  const clock = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(now);
  const modes = arg === "open" || arg === "close" ? [arg] : modesFor(mins(clock), s);
  const jobs = modes.map(mode => ({ mode, fetch: fetchAt(mode, s), open: s.open, close: s.close, date: today }));
  console.error(`${today}: ${s.special ? "special session" : s.trading ? "normal day" : "weekend"} ${s.open}-${s.close}; this start handles: ${modes.join(", ") || "nothing"}`);
  console.log("jobs=" + JSON.stringify(jobs));
}
