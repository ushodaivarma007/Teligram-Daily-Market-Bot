// Posts a PNG to the Rupayi Telugu Official channel (the bot must be an admin there, allowed to post).
// Needs env TELEGRAM_BOT_TOKEN. Usage: node post-telegram.js out.png open|close
//        node post-telegram.js --check      (read-only: confirms the bot can post in the channel; sends nothing)
const fs = require("fs"), net = require("net"), dns = require("dns");
// GitHub's machines have no IPv6, and Node gives each address only 1/4 second before dropping it, which
// shows up as an instant "fetch failed". Use IPv4 with the normal connection time limit instead.
if (net.setDefaultAutoSelectFamily) net.setDefaultAutoSelectFamily(false);
dns.setDefaultResultOrder("ipv4first");

const CHAT = process.env.TELEGRAM_CHANNEL || "@RupayiTeluguOfficial";
const WAITS = [10, 30];   // seconds between tries: 3 tries in all
const pause = s => new Promise(r => setTimeout(r, s * 1000));
const api = (tok, method) => `https://api.telegram.org/bot${tok}/${method}`;
const call = async (tok, method) => (await fetch(api(tok, method), { signal: AbortSignal.timeout(20000) })).json();
const detail = e => `${e.message} (${(e.cause && (e.cause.code || e.cause.message)) || e.name})`;

// True only when the request certainly never reached Telegram, so sending again cannot create a double post
function neverConnected(e) {
  const c = e.cause;
  if (!c) return false;
  if (["ENOTFOUND", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT"].includes(c.code)) return true;
  if (/before secure TLS connection/i.test(c.message || "")) return true;
  return (c.errors || [c]).every(x => x.syscall === "connect");   // several addresses tried = a list of errors
}
// posted.flag tells later runs of the day not to post this again
const remember = note => fs.writeFileSync("posted.flag", note);

async function send(tok, fd) {
  for (let i = 0; ; i++) {
    let why, wait = WAITS[i];
    // Knock first. This posts nothing, so it is always safe to repeat; the photo then uses the open connection.
    try { await call(tok, "getMe"); } catch (e) { why = "cannot reach Telegram: " + detail(e); }
    if (!why) {
      try {
        const r = await fetch(api(tok, "sendPhoto"), { method: "POST", body: fd, signal: AbortSignal.timeout(90000) });
        const j = await r.json().catch(() => ({ ok: false, description: "unreadable reply" }));
        if (j.ok) return j;
        why = `HTTP ${r.status}: ${j.description}`;   // Telegram refused it, so it is not in the channel
        if (r.status === 429 && wait !== undefined) wait = Math.max(wait, (j.parameters && j.parameters.retry_after) || 0);
      } catch (e) {
        why = detail(e);
        if (!neverConnected(e)) {   // it may have gone through: do not risk posting twice in the channel
          remember("maybe " + why);
          throw new Error("Telegram may or may not have received it - check the channel. " + why);
        }
      }
    }
    if (wait === undefined) throw new Error("Telegram failed after 3 tries: " + why);
    console.log(`Post failed (${why}); trying again in ${wait} s`);
    await pause(wait);
  }
}

// Read-only questions for --check: safe to repeat
async function ask(tok, method) {
  for (let i = 0; ; i++) {
    try { return await call(tok, method); }
    catch (e) {
      if (WAITS[i] === undefined) throw new Error("cannot reach Telegram: " + detail(e));
      console.log(`Cannot reach Telegram (${detail(e)}); trying again in ${WAITS[i]} s`);
      await pause(WAITS[i]);
    }
  }
}

(async () => {
  const tok = process.env.TELEGRAM_BOT_TOKEN;
  if (!tok) throw new Error("Set the TELEGRAM_BOT_TOKEN secret");
  if (process.argv[2] === "--check") {
    const me = await ask(tok, "getMe");
    const chat = await ask(tok, "getChat?chat_id=" + encodeURIComponent(CHAT));
    if (!chat.ok) throw new Error(`Cannot see ${CHAT}: ${chat.description}`);
    const m = await ask(tok, `getChatMember?chat_id=${encodeURIComponent(CHAT)}&user_id=${me.result.id}`);
    if (!m.ok) throw new Error(`Bot is not a member of ${CHAT}: ${m.description}`);
    const st = m.result.status, can = st === "creator" || (st === "administrator" && m.result.can_post_messages !== false);
    console.log(`Channel "${chat.result.title}" (${CHAT}): bot is ${st}, can post: ${can}`);
    if (!can) throw new Error("Bot must be a channel administrator with permission to post messages");
    return;
  }
  const [img, mode] = [process.argv[2], process.argv[3]];
  const title = mode === "close" ? "Market Close" : "Market Open";
  const fd = new FormData();
  fd.append("chat_id", CHAT); fd.append("caption", title);   // short heading only; the full disclaimer is printed on the image
  fd.append("photo", new Blob([fs.readFileSync(img)], { type: "image/png" }), "market.png");
  const j = await send(tok, fd);
  remember("message " + j.result.message_id);
  console.log("Posted to", CHAT, "message id", j.result.message_id);
})().catch(e => { console.error("::error title=Telegram post failed::" + e.message); process.exit(1); });
