/* sylent.eu: the status helper (a Cloudflare Worker)

   sylent.eu shows whether the Kick channel is live, the newest YouTube video, the game being
   played on Steam and the song playing on Spotify. A page can't ask those sites itself (they don't answer other websites' pages,
   and Steam needs an API key, which must stay secret), so this Worker asks them and hands the page
   one answer.

     GET /
       200 { "kick":    { "live", "title", "viewers", "category", "url",
                          "lastLive": { "at", "title", "category" } | null } | null,
             "youtube": { "id", "title", "url", "thumbnail", "published" } | null,
             "steam":   { "online", "playing", "appid", "level", "games",
                          "recent": [{ "appid", "name", "hours", "hoursTwoWeeks" }] } | null,
             "spotify": { "playing": true, "track", "artist", "album", "art", "url",
                          "progressMs", "durationMs", "at" } | { "playing": false } | null }

     GET /projects
       200 { "projects": { "<owner/repo>": { "version", "committedAt", "building", "deployedAt" } } }
           For sylent.eu's project cards: the version (like every site's corner, js/version.js: <last commit's date><its short hash><commits>, "20261209879054b65"), when the last commit
           was made, whether GitHub is rebuilding the site right now and when its last deploy finished
           (null for a site without a deploy workflow). Asked of GitHub here, once for everyone, because
           GitHub lets each visitor ask only 60 times an hour. Kept PROJECTS_SECONDS (with the
           GITHUB_TOKEN secret, a token that can only read public repositories, a shorter while).

     POST /contact   { "site", "message", "contact", "website" }   (JSON)
       200 { "sent": true }   400 { "error" }   429 { "error" } (too many from this visitor)
           The "Report an issue" form (sylent.eu/#contact, linked from every site's footer): the
           message is mailed to me through Resend (the RESEND_API_KEY secret). If that fails, it goes
           to a private Discord channel (the DISCORD_WEBHOOK secret: its webhook address). "site" is one of CONTACT_SITES, "contact" optional (how to answer),
           "website" a field people don't see: filled in, it's a bot, which is told it was sent.
           At most CONTACT_PER_HOUR a visitor (by IP address, not kept or sent anywhere).

   Each part is null when that site doesn't answer, so one failing leaves the others.
   Answers are reused for a while (Spotify: 5 seconds, Steam "now playing": 15 seconds, Kick:
   1 minute, YouTube and the Steam profile: 30 minutes), however many people have the page open.
   The page asks every 10 seconds, so Steam and Spotify are close to live.

   Setup: see worker/README.md. Secret STEAM_API_KEY; for Spotify the secrets SPOTIFY_CLIENT_ID,
   SPOTIFY_CLIENT_SECRET and SPOTIFY_REFRESH_TOKEN (made once with worker/spotify-token.mjs);
   RESEND_API_KEY and DISCORD_WEBHOOK for the contact form; ALLOWED_ORIGINS lists the sites that may read it. */

const CHANNELS = {
  kick: "sylentxd",                         // kick.com/<this>
  youtube: "UCMKQXNO9e-RYKvaHXJ7641w",      // the YouTube channel's id (UC…), not the @name
  steam: "slntxd",                          // steamcommunity.com/id/<this>, or the 17-digit id
};

const STEAM_API = "https://api.steampowered.com";
const DAY = 24 * 3600;

export default {
  async fetch(request, env, ctx) {
    const cors = corsHeaders(request, env);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    if (new URL(request.url).pathname === "/contact") return contact(request, env, cors);
    if (new URL(request.url).pathname === "/projects" && request.method === "GET") {
      return reply(await projects(env, ctx), 200, { ...cors, "Cache-Control": "no-store" });
    }
    if (request.method !== "GET") return reply({ error: "Only GET is supported." }, 405, cors);
    if (new URL(request.url).pathname !== "/") return reply({ error: "Not found." }, 404, cors);

    // Each part separately: one site failing leaves the others.
    const part = (promise) => promise.catch((error) => { console.error(error); return null; });
    const [kick, youtube, steam, spotify] = await Promise.all([
      part(cached(ctx, "kick", kickStatus, 60)),
      part(cached(ctx, "youtube", latestVideo, 30 * 60)),
      part(steamStatus(env, ctx)),
      part(spotifyStatus(env, ctx)),
    ]);
    return reply({ kick, youtube, steam, spotify }, 200, { ...cors, "Cache-Control": "no-store" });
  },
};

// --- Projects (GitHub) -----------------------------------------------------------------------------

// The repositories on sylent.eu's project cards, and the workflow that deploys each (none: GitHub Pages
// publishes it straight from the branch, and the last commit is when it went live).
const REPOS = {
  "sylentxd/dealium": "update-and-deploy.yml",
  "sylentxd/cheevio": "deploy.yml",
  "sylentxd/spotted": "deploy.yml",
  "sylentxd/dopamine": null,
};
const RUNNING = ["queued", "in_progress", "waiting", "requested", "pending"];

async function projects(env, ctx) {
  // A token lets this ask 5,000 times an hour instead of 60 (shared with others on Cloudflare's addresses).
  const seconds = env.GITHUB_TOKEN ? 90 : 10 * 60;
  const github = (path) => fetch(`https://api.github.com/repos/${path}`, {
    headers: {
      Accept: "application/vnd.github+json",
      "User-Agent": "sylent.eu status",
      ...(env.GITHUB_TOKEN ? { Authorization: `Bearer ${env.GITHUB_TOKEN}` } : {}),
    },
  });
  const one = async (repo, workflow) => {
    const answer = { version: null, committedAt: null, building: false, deployedAt: null };
    const commits = await github(`${repo}/commits?per_page=1`);
    if (commits.ok) {
      const last = /[?&]page=(\d+)[^>]*>;\s*rel="last"/.exec(commits.headers.get("link") ?? "");
      const [commit] = (await commits.json()) ?? [];
      answer.committedAt = commit?.commit?.committer?.date ?? null;
      const date = String(answer.committedAt ?? "").slice(0, 10).replace(/-/g, "");   // "2026-12-09T…" → "20261209"
      const sha = String(commit?.sha ?? "");
      if (/^\d{8}$/.test(date) && /^[0-9a-f]{40}$/.test(sha)) answer.version = `${date}${sha.slice(0, 7)}${last ? last[1] : 1}`;
    }
    if (workflow) {
      const runs = await github(`${repo}/actions/workflows/${workflow}/runs?per_page=5`);
      if (runs.ok) {
        const list = (await runs.json())?.workflow_runs ?? [];
        answer.building = RUNNING.includes(list[0]?.status);
        answer.deployedAt = list.find((run) => run.conclusion === "success")?.updated_at ?? null;
      }
    } else {
      answer.deployedAt = answer.committedAt;
    }
    return answer;
  };
  return cached(ctx, "projects", async () => {
    const entries = await Promise.all(Object.entries(REPOS).map(async ([repo, workflow]) => {
      try { return [repo, await one(repo, workflow)]; } catch (error) { console.error(repo, error); return [repo, null]; }
    }));
    return { projects: Object.fromEntries(entries) };
  }, (value) => {
    // GitHub didn't answer for any of them (usually its limit for Cloudflare's shared addresses): asked
    // again in a minute instead of keeping the empty answer for the whole while.
    const none = Object.values(value.projects).every((project) => !project?.version);
    if (none) console.warn("projects: GitHub didn't answer" + (env.GITHUB_TOKEN ? "" : " (no GITHUB_TOKEN set)"));
    return none ? 60 : seconds;
  });
}

// --- The contact form -----------------------------------------------------------------------------

const CONTACT_SITES = ["sylent.eu", "Dealium", "Cheevio", "Spotted", "Dopamine", "Something else"];
const CONTACT_PER_HOUR = 5;
// Resend's shared test address: it can only mail the Resend account's own address, so that has to be MAIL_TO.
const MAIL_FROM = "sylent.eu contact <onboarding@resend.dev>";
const MAIL_TO = ["sylent", "sylent.eu"].join("@");   // not written out: fewer spam bots find it

async function contact(request, env, cors) {
  if (request.method !== "POST") return reply({ error: "Send the form with POST." }, 405, cors);
  if (!cors["Access-Control-Allow-Origin"]) return reply({ error: "Not allowed from this page." }, 403, cors);
  if (!env.RESEND_API_KEY && !env.DISCORD_WEBHOOK) return reply({ error: "The contact form isn't set up yet." }, 503, cors);

  const form = await request.json().catch(() => null);
  if (!form || typeof form !== "object") return reply({ error: "Something went wrong with the form. Try again." }, 400, cors);
  if (String(form.website ?? "").trim()) return reply({ sent: true }, 200, cors);   // the hidden field: a bot
  const site = CONTACT_SITES.includes(form.site) ? form.site : "Something else";
  const message = String(form.message ?? "").trim();
  const from = String(form.contact ?? "").trim().slice(0, 200);
  if (message.length < 10) return reply({ error: "Tell me a little more (at least 10 characters)." }, 400, cors);
  if (message.length > 2000) return reply({ error: "That's a bit long: keep it under 2,000 characters." }, 400, cors);

  // A few messages an hour per visitor, counted in this data centre's cache (the IP isn't kept anywhere else).
  const visitor = request.headers.get("CF-Connecting-IP") ?? "unknown";
  const key = new Request(`https://status.cache/contact/${encodeURIComponent(visitor)}`);
  const count = Number(await (await caches.default.match(key))?.text()) || 0;
  if (count >= CONTACT_PER_HOUR) return reply({ error: "That's a lot of messages: try again in an hour." }, 429, cors);
  await caches.default.put(key, new Response(String(count + 1), { headers: { "Cache-Control": "max-age=3600" } }));

  // By mail; when that isn't set up or doesn't go through, to Discord, so no message is lost.
  const sent = await sendMail(env, site, message, from) || await sendDiscord(env, site, message, from);
  if (!sent) return reply({ error: "It didn't go through. Try again in a minute." }, 502, cors);
  return reply({ sent: true }, 200, cors);
}

/** Mails the message to me through Resend. Whether it went through. */
async function sendMail(env, site, message, from) {
  if (!env.RESEND_API_KEY) return false;
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json", "User-Agent": "contact-form/1.0" },
      body: JSON.stringify({
        from: MAIL_FROM,
        to: MAIL_TO,
        subject: `Report: ${site}`,
        text: `${message}\n\n--\nReply to: ${from || "(not given)"}`,
        // Pressing Reply answers the visitor, when what they left is a mail address.
        ...(/^[\w.+-]+@[a-z\d-]+(\.[a-z\d-]+)+$/i.test(from) && { reply_to: from }),
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) console.error("contact: Resend answered", response.status, await response.text());
    return response.ok;
  } catch (error) {
    console.error("contact: Resend didn't answer", error);
    return false;
  }
}

/** Posts the message to the private Discord channel. Whether it went through. */
async function sendDiscord(env, site, message, from) {
  if (!env.DISCORD_WEBHOOK) return false;
  try {
    const response = await fetch(env.DISCORD_WEBHOOK, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "sylent.eu contact",
        allowed_mentions: { parse: [] },   // an @everyone in the message stays plain text
        embeds: [{
          title: `Report: ${site}`,
          description: message,
          color: 0xe0204f,
          fields: [{ name: "Reply to", value: from || "(not given)" }],
          timestamp: new Date().toISOString(),
        }],
      }),
    });
    if (!response.ok) console.error("contact: Discord answered", response.status);
    return response.ok;
  } catch (error) {
    console.error("contact: Discord didn't answer", error);
    return false;
  }
}

/** A value from the Worker's cache, or made by `make` and kept for `seconds` (or seconds(value)). */
async function cached(ctx, key, make, seconds) {
  const cache = caches.default;
  const cacheKey = new Request(`https://status.cache/${key}`);
  const hit = await cache.match(cacheKey);
  if (hit) return hit.json();
  const value = await make();
  ctx.waitUntil(cache.put(cacheKey, new Response(JSON.stringify(value), {
    headers: { "Cache-Control": `max-age=${typeof seconds === "function" ? seconds(value) : seconds}` },
  })));
  return value;
}

/** Whether the Kick channel is live, and its last stream, from Kick's public channel data. */
async function kickStatus() {
  const response = await fetch(`https://kick.com/api/v1/channels/${CHANNELS.kick}`, {
    headers: { Accept: "application/json", "User-Agent": "Mozilla/5.0 (compatible; sylent.eu status)" },
  });
  if (!response.ok) throw new Error(`Kick: HTTP ${response.status}`);
  const channel = await response.json();
  const stream = channel?.livestream;
  const live = Boolean(stream?.is_live);

  // The newest finished stream (Kick keeps a list while the channel has past broadcasts).
  const last = (channel?.previous_livestreams ?? [])
    .filter((item) => item && !item.is_live && (item.start_time || item.created_at))
    .sort((a, b) => Date.parse(b.start_time || b.created_at) - Date.parse(a.start_time || a.created_at))[0];
  const kickDate = (value) => new Date(String(value).replace(" ", "T") + (/[zZ+]/.test(value) ? "" : "Z")).toISOString();

  return {
    live,
    title: live ? String(stream.session_title ?? "") : null,
    viewers: live ? Number(stream.viewer_count) || 0 : null,
    category: live ? (stream.categories?.[0]?.name ?? null) : null,
    url: `https://kick.com/${CHANNELS.kick}`,
    lastLive: last ? {
      at: kickDate(last.start_time || last.created_at),
      title: String(last.session_title ?? ""),
      category: last.categories?.[0]?.name ?? null,
    } : null,
  };
}

/** The newest video on the YouTube channel, from its public feed. */
async function latestVideo() {
  const response = await fetch(`https://www.youtube.com/feeds/videos.xml?channel_id=${CHANNELS.youtube}`);
  if (!response.ok) throw new Error(`YouTube feed: HTTP ${response.status}`);
  const entry = /<entry>([\s\S]*?)<\/entry>/.exec(await response.text())?.[1];
  if (!entry) return null;
  const read = (name) => new RegExp(`<${name}>([^<]*)</${name}>`).exec(entry)?.[1] ?? "";
  const id = read("yt:videoId");
  return {
    id,
    title: decodeXml(read("title")),
    url: `https://www.youtube.com/watch?v=${id}`,
    thumbnail: `https://i.ytimg.com/vi/${id}/mqdefault.jpg`,
    published: read("published") || null,
  };
}

const decodeXml = (text) => text
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
  .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code))).replace(/&amp;/g, "&");

/**
 * Steam: online and the game being played (asked every minute), plus the profile's level, number
 * of games and recently played games (every 30 minutes). The games need the profile's
 * "Game details" to be public; whatever Steam doesn't give is left null or empty.
 */
async function steamStatus(env, ctx) {
  if (!env.STEAM_API_KEY) return null;
  const steamid = await cached(ctx, "steamid", () => resolveSteamId(CHANNELS.steam, env), DAY);
  if (!steamid) return null;
  const quiet = (promise) => promise.catch((error) => { console.error(error); return null; });
  const [now, profile] = await Promise.all([
    quiet(cached(ctx, "steam-now", () => steamPlaying(steamid, env), 15)),
    quiet(cached(ctx, "steam-profile", () => steamProfile(steamid, env), 30 * 60)),
  ]);
  if (!now && !profile) return null;
  return {
    online: now?.online ?? false,
    playing: now?.playing ?? null,
    appid: now?.appid ?? null,
    level: profile?.level ?? null,
    games: profile?.games ?? null,
    recent: profile?.recent ?? [],
  };
}

const steamCall = async (path, params, env) => {
  const response = await fetch(`${STEAM_API}/${path}?` + new URLSearchParams({ key: env.STEAM_API_KEY, ...params }));
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
  return (await response.json())?.response ?? {};
};

/** Online, and the game being played right now. */
async function steamPlaying(steamid, env) {
  const player = (await steamCall("ISteamUser/GetPlayerSummaries/v2/", { steamids: steamid }, env)).players?.[0];
  if (!player) return null;
  return {
    online: Number(player.personastate) > 0,
    playing: player.gameextrainfo ? String(player.gameextrainfo) : null,
    appid: player.gameid ? Number(player.gameid) : null,
  };
}

/** Steam level, number of games owned, and the 3 games played most recently. */
async function steamProfile(steamid, env) {
  const hours = (minutes) => Math.round((Number(minutes) || 0) / 6) / 10;   // one decimal
  const [level, owned, recent] = await Promise.all([
    steamCall("IPlayerService/GetSteamLevel/v1/", { steamid }, env).catch(() => ({})),
    steamCall("IPlayerService/GetOwnedGames/v1/", { steamid, include_played_free_games: "1" }, env).catch(() => ({})),
    steamCall("IPlayerService/GetRecentlyPlayedGames/v1/", { steamid, count: "3" }, env).catch(() => ({})),
  ]);
  return {
    level: Number.isInteger(level.player_level) ? level.player_level : null,
    games: Number.isInteger(owned.game_count) ? owned.game_count : null,
    recent: (recent.games ?? []).slice(0, 3).map((game) => ({
      appid: Number(game.appid),
      name: String(game.name ?? ""),
      hours: hours(game.playtime_forever),
      hoursTwoWeeks: hours(game.playtime_2weeks),
    })),
  };
}

// --- Spotify ----------------------------------------------------------------------------------------

/**
 * The song (or podcast episode) playing on Spotify right now: { playing: true, track, artist, … },
 * or { playing: false } when nothing is (paused, or Spotify closed). null without the secrets.
 * Spotify only says this to an app the account owner allowed, once: that's the refresh token
 * (worker/spotify-token.mjs), which the Worker swaps for a short-lived access token (kept 50 minutes).
 */
async function spotifyStatus(env, ctx) {
  if (!env.SPOTIFY_CLIENT_ID || !env.SPOTIFY_CLIENT_SECRET || !env.SPOTIFY_REFRESH_TOKEN) return null;
  return cached(ctx, "spotify-now", async () => {
    const ask = (token) => fetch("https://api.spotify.com/v1/me/player/currently-playing?additional_types=track,episode", {
      headers: { Authorization: `Bearer ${token}` },
    });
    let response = await ask(await cached(ctx, "spotify-token", () => spotifyToken(env), 50 * 60));
    // The kept token stopped working early: get a new one and ask once more.
    if (response.status === 401) response = await ask(await spotifyToken(env));
    if (response.status === 204) return { playing: false };   // nothing playing (or Spotify closed)
    if (!response.ok) throw new Error(`Spotify: HTTP ${response.status}`);
    const data = await response.json();
    const item = data?.item;
    if (!data?.is_playing || !item) return { playing: false };   // paused, or an ad
    const episode = item.type === "episode";
    const images = (episode ? item.images : item.album?.images) ?? [];
    return {
      playing: true,
      track: String(item.name ?? ""),
      artist: episode ? String(item.show?.name ?? "") : (item.artists ?? []).map((artist) => artist.name).join(", "),
      album: episode ? null : String(item.album?.name ?? ""),
      art: images.at(-1)?.url ?? images[0]?.url ?? null,   // the smallest picture
      url: String(item.external_urls?.spotify ?? "https://open.spotify.com/"),
      progressMs: Number(data.progress_ms) || 0,
      durationMs: Number(item.duration_ms) || 0,
      at: Date.now(),   // when this was asked: progress moves on from here
    };
  }, 5);
}

/** A fresh access token (valid an hour) from the refresh token. */
async function spotifyToken(env) {
  const response = await fetch("https://accounts.spotify.com/api/token", {
    method: "POST",
    headers: {
      Authorization: `Basic ${btoa(`${env.SPOTIFY_CLIENT_ID}:${env.SPOTIFY_CLIENT_SECRET}`)}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: env.SPOTIFY_REFRESH_TOKEN }),
  });
  if (!response.ok) throw new Error(`Spotify token: HTTP ${response.status}`);
  const token = (await response.json())?.access_token;
  if (!token) throw new Error("Spotify token: none in the answer");
  return token;
}

/** The 17-digit account id for a custom profile name (or the id itself). */
async function resolveSteamId(name, env) {
  if (/^7656\d{13}$/.test(name)) return name;
  const response = await fetch(`${STEAM_API}/ISteamUser/ResolveVanityURL/v1/?` + new URLSearchParams({
    key: env.STEAM_API_KEY, vanityurl: name,
  }));
  if (!response.ok) throw new Error(`ResolveVanityURL: HTTP ${response.status}`);
  const data = await response.json();
  return data?.response?.success === 1 ? String(data.response.steamid) : null;
}

/** Only the sites in ALLOWED_ORIGINS may read the answers. */
function corsHeaders(request, env) {
  const origin = request.headers.get("Origin") ?? "";
  const allowed = (env.ALLOWED_ORIGINS ?? "").split(",").map((item) => item.trim()).filter(Boolean);
  const headers = { "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Access-Control-Allow-Headers": "Content-Type", Vary: "Origin" };
  if (allowed.includes(origin)) headers["Access-Control-Allow-Origin"] = origin;
  return headers;
}

function reply(body, status, headers) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...headers, "Content-Type": "application/json; charset=utf-8" },
  });
}
