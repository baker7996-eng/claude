import { readFileSync, writeFileSync } from "node:fs";
import makeWASocket, {
  areJidsSameUser,
  DisconnectReason,
  fetchLatestBaileysVersion,
  useMultiFileAuthState,
  type WAMessage,
  type WASocket,
} from "@whiskeysockets/baileys";
import pino from "pino";
import qrcode from "qrcode-terminal";
import { toWhatsApp } from "../../src/lib/whatsapp.ts";
import { answer, type ChatLine } from "./claude.ts";
import { appUrl, latestWriteups, leagueFacts } from "./league-app.ts";

const GROUP_NAME = (process.env.GROUP_NAME ?? "").toLowerCase();
const DAILY_LIMIT = Number(process.env.DAILY_REPLY_LIMIT ?? 30);
const POST_WRITEUPS = process.env.POST_WRITEUPS !== "off";
const WRITEUP_CHECK_MS = 15 * 60 * 1000;
const PER_PERSON_COOLDOWN_MS = 20 * 1000;
const STATE_FILE = "state.json";
// "own": the bot is linked to the owner's own WhatsApp (no spare number). Its messages
// then come from the owner's account, so they carry a label and only "@claude" triggers it.
const OWN_NUMBER = process.env.BOT_MODE === "own";
const OWNER_NAME = process.env.OWNER_NAME ?? "Ed";
const LABEL = OWN_NUMBER ? "🤖 *Claude:* " : "";
// Phone number (international, digits only) to log in with a pairing code instead of a QR code.
const PAIR_PHONE = (process.env.PAIR_PHONE ?? "").replace(/\D/g, "");

// --- small persisted state: which write-ups were posted, today's reply count ---
interface State {
  postedSlugs: string[] | null; // null until the first check seeds it
  day: string;
  repliesToday: number;
}
function loadState(): State {
  try {
    return JSON.parse(readFileSync(STATE_FILE, "utf8"));
  } catch {
    return { postedSlugs: null, day: "", repliesToday: 0 };
  }
}
const state = loadState();
const saveState = () => writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));

let sock: WASocket;
let pairingRequested = false;
let groupJid: string | null = null;
const recent: ChatLine[] = []; // last few messages in the group, for context
const lastAsked = new Map<string, number>();

function remember(line: ChatLine) {
  recent.push({ ...line, text: line.text.slice(0, 500) });
  if (recent.length > 20) recent.shift();
}

function textOf(msg: WAMessage): string {
  const m = msg.message;
  return (m?.conversation ?? m?.extendedTextMessage?.text ?? "").trim();
}

/** Is this message addressed to the bot: "@claude", an @-mention of the bot, or a reply to the bot? */
function isForBot(msg: WAMessage, text: string): boolean {
  if (/@claude\b/i.test(text)) return true;
  const ctx = msg.message?.extendedTextMessage?.contextInfo;
  if (OWN_NUMBER) {
    // Mentions of this account mean the owner, so only replies to a labelled bot message count.
    const quoted = ctx?.quotedMessage;
    const quotedText = quoted?.conversation ?? quoted?.extendedTextMessage?.text ?? "";
    return quotedText.startsWith(LABEL.trim());
  }
  const me = [sock.user?.id, sock.user?.lid].filter(Boolean) as string[];
  const mentioned = ctx?.mentionedJid ?? [];
  if (mentioned.some((j) => me.some((m) => areJidsSameUser(j, m)))) return true;
  return !!ctx?.participant && me.some((m) => areJidsSameUser(ctx.participant!, m));
}

async function findGroup() {
  const groups = Object.values(await sock.groupFetchAllParticipating());
  const match = groups.find((g) => GROUP_NAME && g.subject.toLowerCase().includes(GROUP_NAME));
  if (match) {
    groupJid = match.id;
    console.log(`Listening in group "${match.subject}".`);
  } else {
    console.log(
      `No group matching GROUP_NAME="${GROUP_NAME}". Groups this number is in:\n` +
        groups.map((g) => `  - ${g.subject}`).join("\n") +
        "\nSet GROUP_NAME in .env to (part of) the right one and restart.",
    );
  }
}

async function handleMessage(msg: WAMessage) {
  if (!groupJid || msg.key.remoteJid !== groupJid) return;
  const text = textOf(msg);
  if (!text) return;
  const name = msg.key.fromMe ? OWNER_NAME : msg.pushName || "Someone";
  // The bot's own messages: everything from this account on a spare number; labelled ones on the owner's.
  if (msg.key.fromMe && (!OWN_NUMBER || text.startsWith(LABEL.trim()))) {
    remember({ name: "Claude", text: text.replace(LABEL.trim(), "").trim(), fromBot: true });
    return;
  }
  const forBot = isForBot(msg, text);
  remember({ name, text, fromBot: false });
  if (!forBot) return;

  const today = new Date().toISOString().slice(0, 10);
  if (state.day !== today) {
    state.day = today;
    state.repliesToday = 0;
  }
  const sender = msg.key.participant ?? msg.key.remoteJid ?? name;
  if (Date.now() - (lastAsked.get(sender) ?? 0) < PER_PERSON_COOLDOWN_MS) return; // spam guard
  lastAsked.set(sender, Date.now());
  if (state.repliesToday >= DAILY_LIMIT) {
    if (state.repliesToday === DAILY_LIMIT) {
      state.repliesToday++;
      saveState();
      await sock.sendMessage(groupJid, { text: LABEL + "That's my lot for today, lads. Back tomorrow." }, { quoted: msg });
    }
    return;
  }

  const facts = await leagueFacts();
  if (!facts) {
    await sock.sendMessage(groupJid, { text: LABEL + "Can't reach the league app right now. Try me again in a bit." }, { quoted: msg });
    return;
  }
  try {
    await sock.sendPresenceUpdate("composing", groupJid);
    const question = text.replace(/@claude\b/gi, "").trim() || "Say hello.";
    const result = await answer(facts, recent.slice(0, -1), name, question);
    const reply = result.text ?? "I'm going to sit that one out.";
    state.repliesToday++;
    saveState();
    await sock.sendMessage(groupJid, { text: LABEL + reply }, { quoted: msg });
    if (result.text !== null) {
      const u = result.usage;
      console.log(
        `Replied to ${name} (${state.repliesToday}/${DAILY_LIMIT} today). Tokens: ${u.input_tokens} in, ` +
          `${u.cache_read_input_tokens ?? 0} cached, ${u.output_tokens} out.`,
      );
    } else {
      console.log(`No answer for ${name}: ${result.reason}`);
    }
  } catch (err) {
    console.error("Claude request failed:", err);
    await sock.sendMessage(groupJid, { text: LABEL + "Something went wrong my end. Try again shortly." }, { quoted: msg });
  }
}

/** Post any newly published write-up into the group (first run just records what already exists). */
async function checkWriteups() {
  if (!groupJid || !POST_WRITEUPS) return;
  const writeups = await latestWriteups(2);
  if (!writeups) return; // app unreachable: try again next time
  if (state.postedSlugs === null) {
    state.postedSlugs = writeups.map((w) => w.slug);
    saveState();
    console.log(`Write-ups already published (won't repost): ${state.postedSlugs.join(", ") || "none"}`);
    return;
  }
  for (const w of [...writeups].reverse()) {
    if (state.postedSlugs.includes(w.slug)) continue;
    const link = `\n\nRead it on the app: ${appUrl}/writeups/${w.slug}`;
    await sock.sendMessage(groupJid, { text: (OWN_NUMBER ? "🤖 " : "") + toWhatsApp(w.markdown) + link });
    state.postedSlugs.push(w.slug);
    saveState();
    console.log(`Posted ${w.slug} to the group.`);
  }
}

async function start() {
  const { state: auth, saveCreds } = await useMultiFileAuthState("auth");
  const { version } = await fetchLatestBaileysVersion();
  sock = makeWASocket({ auth, version, logger: pino({ level: "warn" }) });
  sock.ev.on("creds.update", saveCreds);

  sock.ev.on("connection.update", async ({ connection, lastDisconnect, qr }) => {
    if (qr && PAIR_PHONE && !auth.creds.registered) {
      if (pairingRequested) return; // WhatsApp refreshes the QR every ~20s; one code is enough
      pairingRequested = true;
      const code = await sock.requestPairingCode(PAIR_PHONE);
      console.log(`PAIRING CODE: ${code}`);
      console.log("On the phone: WhatsApp > Settings > Linked devices > Link a device > Link with phone number instead, then enter the code.");
    } else if (qr) {
      console.log("Scan this with WhatsApp on the bot's phone: Settings > Linked devices > Link a device.");
      qrcode.generate(qr, { small: true });
    }
    if (connection === "open") {
      console.log("Connected to WhatsApp.");
      await findGroup();
      await checkWriteups();
    }
    if (connection === "close") {
      const code = (lastDisconnect?.error as { output?: { statusCode?: number } } | undefined)?.output?.statusCode;
      if (code === DisconnectReason.loggedOut) {
        console.log("Logged out of WhatsApp. Delete the auth folder and run again to scan a new QR code.");
        process.exit(1);
      }
      console.log("Connection closed, reconnecting...");
      setTimeout(start, 3000);
    }
  });

  sock.ev.on("messages.upsert", async ({ messages, type }) => {
    if (type !== "notify") return;
    for (const msg of messages) await handleMessage(msg);
  });
}

setInterval(() => checkWriteups().catch((e) => console.error("Write-up check failed:", e)), WRITEUP_CHECK_MS);
start().catch((e) => {
  console.error(e);
  process.exit(1);
});
