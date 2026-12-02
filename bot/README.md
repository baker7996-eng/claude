# No Friends in Fantasy WhatsApp bot

A small program that sits in the league's WhatsApp group on its own phone
number. It does two things:

1. **Posts write-ups.** Every 15 minutes it checks the app; when a new preview
   or review is published it posts it into the group, formatted for WhatsApp,
   with a link to the app.
2. **Chats.** When someone writes `@claude ...` (or @-mentions the bot, or
   replies to one of its messages) it answers using Claude, from the league's
   live fact sheets and the latest write-up. Same voice as the write-ups.

Ground rules built in: no transfer, waiver, trade or team-selection advice for
anyone (that stays on each person's private My team page), no invented numbers,
no revealing PINs or tokens, and a daily reply limit (30 by default) plus a
20-second per-person cooldown so the API credits can't run away.

It uses WhatsApp's unofficial WhatsApp Web route (the Baileys library), which is
against WhatsApp's terms: use a spare number, never your personal one, in case
WhatsApp bans it.

## The bot's number (no second phone needed)

Free "receive SMS online" numbers don't work: they're public, so anyone could
take over the account, and WhatsApp blocks most of them. Instead:

1. Order a free pay-as-you-go SIM (receiving texts costs nothing).
2. Put it in your phone just long enough to receive WhatsApp's verification
   text (or use a dual-SIM / eSIM slot).
3. Install the **WhatsApp Business** app (free) on the same phone and register
   it with the new number. It runs alongside your normal WhatsApp, separately.
4. Add that number to the group, then link the bot to the WhatsApp Business
   account with a pairing code (set `PAIR_PHONE` in `.env`).

WhatsApp keeps a linked device logged in only while the phone app is used now
and then, so keep WhatsApp Business installed and open it occasionally.

## What you need

- A spare phone number with WhatsApp installed, added to the group.
- A computer that stays on: an old laptop, a Raspberry Pi, or a free cloud
  server (Oracle Cloud "Always Free"). The bot stops while the computer is off.
- Node.js 22 or newer on that computer (nodejs.org, "LTS" download).
- A Claude API key from console.anthropic.com. Link your Console organization to
  your Max plan so the monthly API credits land there, and set a monthly spend
  limit under Limits so nothing can be charged beyond them.
- The write-up token (`WRITEUP_TOKEN`) the routine already uses.

## Set up

On the computer that will run the bot:

```
git clone https://github.com/baker7996-eng/claude.git
cd claude/bot
npm install
cp .env.example .env
```

Open `.env` in a text editor and fill in `ANTHROPIC_API_KEY`, `WRITEUP_TOKEN`
and `GROUP_NAME` (part of the group's name). Then:

```
npm start
```

A QR code appears. On the bot's phone open WhatsApp > Settings > Linked devices >
Link a device, and scan it. The terminal then says which group it's listening
in. Leave the window open.

First run only: it records the write-ups already published so it doesn't repost
them; from then on each new one is posted once.

## Everyday

- Stop it: Ctrl+C. Start it again: `npm start` (no QR needed again; the login is
  saved in the `auth` folder, which is never committed).
- Update it after changes: `git pull`, then `npm install`, then `npm start`.
- To stop auto-posting write-ups but keep the chat: add `POST_WRITEUPS=off` to `.env`.
- If WhatsApp logs it out, delete the `auth` folder and run `npm start` to scan again.
