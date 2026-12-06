# sylent.eu status helper

A small Cloudflare Worker that tells sylent.eu whether the Kick channel is live, what the newest
YouTube video is, what is being played on Steam and what's playing on Spotify. The page can't ask those sites itself, and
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

## Spotify: "listening to …"

Spotify only tells an app what you're playing after you allow it once. That gives a **refresh
token**, which the Worker uses to ask Spotify every 30 seconds at most (only while someone has the page open).

1. Your Spotify app (https://developer.spotify.com/dashboard) needs the Redirect URI
   `http://127.0.0.1:8888/callback` and the **Web API**.
2. In this folder: `node spotify-token.mjs`. Paste the app's Client ID and Client secret when it
   asks (app → Settings). A browser opens; allow the app. The terminal then prints the refresh token.
3. Store the three secrets, pasting each when asked, then deploy:
   ```
   npx.cmd wrangler secret put SPOTIFY_CLIENT_ID
   npx.cmd wrangler secret put SPOTIFY_CLIENT_SECRET
   npx.cmd wrangler secret put SPOTIFY_REFRESH_TOKEN
   npx.cmd wrangler deploy
   ```
   (Or add them in the dashboard: **Settings → Variables and Secrets**, type **Secret**.)

The app is only allowed to see what's playing now (`user-read-currently-playing`). Without the
secrets, the Spotify part is left out. Paused or private sessions show nothing. To revoke access,
go to https://www.spotify.com/account/apps.

## Good to know

- **Steam "now playing"** needs the profile's **Game details** to be public
  (Steam → Edit Profile → Privacy Settings). Without the key or with private details, that part
  is simply left out.
- **Kick** sits behind Cloudflare's bot protection and may refuse the Worker. Then the live badge
  never shows; the rest keeps working.
- Test it by opening the Worker's address in a browser: it shows the answer as JSON.
