// Sleeps until HH:MM IST (if that time is still ahead today). GitHub's scheduler can be late,
// so the workflow starts early and waits for the exact minute.
const [h, m] = process.argv[2].split(":").map(Number);
const p = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "numeric", second: "numeric", hour12: false }).formatToParts(new Date());
const g = t => +p.find(x => x.type === t).value;
// to the second, so the fetch starts at HH:MM:00 and never before it
const wait = h * 3600 + m * 60 - ((g("hour") % 24) * 3600 + g("minute") * 60 + g("second"));
if (wait > 0 && wait < 5 * 3600) { console.log("waiting", wait, "s"); setTimeout(() => {}, wait * 1000); } else console.log("no wait");
