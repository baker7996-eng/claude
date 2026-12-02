// Reads from the league web app: fact sheets and published write-ups.
// Vercel's automatic DDoS protection sometimes challenges automated
// requests, so every read retries a few times before giving up.

const APP_URL = (process.env.APP_URL ?? "https://claude-delta-lovat-90.vercel.app").replace(/\/$/, "");
const TOKEN = process.env.WRITEUP_TOKEN ?? "";

export const appUrl = APP_URL;

async function getText(path: string, auth = false): Promise<string | null> {
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const res = await fetch(`${APP_URL}${path}`, {
        headers: auth ? { Authorization: `Bearer ${TOKEN}` } : {},
      });
      const body = await res.text();
      // A Vercel security checkpoint comes back as an HTML page, sometimes with a 200.
      if (res.ok && !body.trimStart().startsWith("<")) return body;
    } catch {
      // network hiccup: retry
    }
    await new Promise((r) => setTimeout(r, attempt * 3000));
  }
  return null;
}

export interface PublishedWriteup {
  slug: string; // e.g. "gw12-review"
  markdown: string;
}

/** The most recent published write-ups, newest first. */
export async function latestWriteups(count = 2): Promise<PublishedWriteup[] | null> {
  const text = await getText(`/api/writeups?latest=${count}`, true);
  if (text === null) return null;
  const parts = text.split(/^===== (\S+) =====$/m).slice(1);
  const out: PublishedWriteup[] = [];
  for (let i = 0; i < parts.length; i += 2) out.push({ slug: parts[i], markdown: parts[i + 1].trim() });
  return out;
}

let factsCache: { at: number; text: string } | null = null;
const FACTS_TTL_MS = 15 * 60 * 1000;

/**
 * Everything Claude may quote in the group: the status page, the latest
 * finished gameweek's results and table, the next gameweek's preview facts and
 * the latest write-up. Cached for 15 minutes so the prompt cache stays warm.
 */
export async function leagueFacts(): Promise<string | null> {
  if (factsCache && Date.now() - factsCache.at < FACTS_TTL_MS) return factsCache.text;
  const [status, review, preview, writeups] = await Promise.all([
    getText("/facts/status"),
    getText("/facts/review?part=league"),
    getText("/facts/preview?part=league"),
    latestWriteups(1),
  ]);
  if (!status && !review && !preview) return factsCache?.text ?? null;
  const text = [
    "## STATUS\n" + (status ?? "(unavailable)"),
    "## LATEST FINISHED GAMEWEEK (results, league stats, table)\n" + (review ?? "(unavailable)"),
    "## NEXT GAMEWEEK (fixtures, stacking, table)\n" + (preview ?? "(unavailable)"),
    "## LATEST WRITE-UP\n" + (writeups?.[0]?.markdown ?? "(unavailable)"),
  ].join("\n\n");
  factsCache = { at: Date.now(), text };
  return text;
}
