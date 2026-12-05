# sylent.eu status helper

A small Cloudflare Worker that tells sylent.eu whether the Kick channel is live, what the newest
YouTube video is, and what is being played on Steam. The page can't ask those sites itself, and
Steam needs an API key that must stay secret, so the Worker asks them instead.

The channels are in `CHANNELS` at the top of `status.js`.

## Set it up (Cloudflare dashboard, no installs)

1. In Cloudflare: **Workers & Pages → Create → Create Worker**. Name it `sylent-status`, then **Deploy**.
2. **Edit code**: replace everything with `status.js`, then **Deploy**.
3. **Settings → Variables and Secrets**:
   - `STEAM_API_KEY`, type **Secret**: your Steam Web API key (the same one as dealium's wishlist
     helper; get one at https://steamcommunity.com/dev/apikey).
   - `ALLOWED_ORIGINS`, type **Text**:
     `https://sylent.eu,https://www.sylent.eu,https://sylentxd.github.io,http://localhost:8000,null`
4. The Worker's address is shown at the top, e.g. `https://sylent-status.<you>.workers.dev`.
   It must match `STATUS_API` in `index.html`.

Or from a terminal, in this folder: `npx wrangler deploy`, then `npx wrangler secret put STEAM_API_KEY`.

## Good to know

- **Steam "now playing"** needs the profile's **Game details** to be public
  (Steam → Edit Profile → Privacy Settings). Without the key or with private details, that part
  is simply left out.
- **Kick** sits behind Cloudflare's bot protection and may refuse the Worker. Then the live badge
  never shows; the rest keeps working.
- Test it by opening the Worker's address in a browser: it shows the answer as JSON.
