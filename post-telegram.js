// Posts a PNG to the Rupayi Telugu Official channel (the bot must be an admin there, allowed to post).
// Needs env TELEGRAM_BOT_TOKEN. Usage: node post-telegram.js out.png open|close
//        node post-telegram.js --check      (read-only: confirms the bot can post in the channel; sends nothing)
const fs = require("fs");
const CHAT = process.env.TELEGRAM_CHANNEL || "@RupayiTeluguOfficial";
const call = async (tok, method, body) => (await fetch(`https://api.telegram.org/bot${tok}/${method}`, body ? { method: "POST", body } : undefined)).json();
(async () => {
  const tok = process.env.TELEGRAM_BOT_TOKEN;
  if (!tok) throw new Error("Set the TELEGRAM_BOT_TOKEN secret");
  if (process.argv[2] === "--check") {
    const me = await call(tok, "getMe");
    const chat = await call(tok, "getChat?chat_id=" + encodeURIComponent(CHAT));
    if (!chat.ok) throw new Error(`Cannot see ${CHAT}: ${chat.description}`);
    const m = await call(tok, `getChatMember?chat_id=${encodeURIComponent(CHAT)}&user_id=${me.result.id}`);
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
  const j = await call(tok, "sendPhoto", fd);
  if (!j.ok) throw new Error("Telegram error: " + JSON.stringify(j));
  console.log("Posted to", CHAT, "message id", j.result.message_id);
})().catch(e => { console.error("FAILED:", e.message); process.exit(1); });
