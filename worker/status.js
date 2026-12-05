/* sylent.eu: the status helper (a Cloudflare Worker)

   sylent.eu shows whether the Kick channel is live, the newest YouTube video and the game being
   played on Steam. A page can't ask those sites itself (they don't answer other websites' pages,
   and Steam needs an API key, which must stay secret), so this Worker asks them and hands the page
   one answer.

     GET /
       200 { "kick":    { "live", "title", "viewers", "category", "url" } | null,
             "youtube": { "id", "title", "url", "thumbnail", "published" } | null,
             "steam":   { "online", "playing", "appid" } | null }

   Each part is null when that site doesn't answer, so one failing leaves the others.
   Answers are reused for a while (Kick and Steam: 1 minute, YouTube: 30 minutes), however many
   people have the page open.

   Setup: see worker/README.md. Secret STEAM_API_KEY; ALLOWED_ORIGINS lists the sites that may read it. */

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
    if (request.method !== "GET") return reply({ error: "Only GET is supported." }, 405, cors);
    if (new URL(request.url).pathname !== "/") return reply({ error: "Not found." }, 404, cors);

    // Each part separately: one site failing leaves the others.
    const part = (promise) => promise.catch((error) => { console.error(error); return null; });
    const [kick, youtube, steam] = await Promise.all([
      part(cached(ctx, "kick", kickStatus, 60)),
      part(cached(ctx, "youtube", latestVideo, 30 * 60)),
      part(cached(ctx, "steam", () => steamPlaying(env, ctx), 60)),
    ]);
    return reply({ kick, youtube, steam }, 200, { ...cors, "Cache-Control": "no-store" });
  },
};

/** A value from the Worker's cache, or made by `make` and kept for `seconds`. */
async function cached(ctx, key, make, seconds) {
  const cache = caches.default;
  const cacheKey = new Request(`https://status.cache/${key}`);
  const hit = await cache.match(cacheKey);
  if (hit) return hit.json();
  const value = await make();
  ctx.waitUntil(cache.put(cacheKey, new Response(JSON.stringify(value), {
    headers: { "Cache-Control": `max-age=${seconds}` },
  })));
  return value;
}

/** Whether the Kick channel is live, from Kick's public channel data. */
async function kickStatus() {
  const response = await fetch(`https://kick.com/api/v2/channels/${CHANNELS.kick}`, {
    headers: { Accept: "application/json", "User-Agent": "Mozilla/5.0 (compatible; sylent.eu status)" },
  });
  if (!response.ok) throw new Error(`Kick: HTTP ${response.status}`);
  const stream = (await response.json())?.livestream;
  const live = Boolean(stream?.is_live);
  return {
    live,
    title: live ? String(stream.session_title ?? "") : null,
    viewers: live ? Number(stream.viewer_count) || 0 : null,
    category: live ? (stream.categories?.[0]?.name ?? null) : null,
    url: `https://kick.com/${CHANNELS.kick}`,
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

/** Online on Steam, and the game being played (only when the profile's game details are public). */
async function steamPlaying(env, ctx) {
  if (!env.STEAM_API_KEY) return null;
  const steamid = await cached(ctx, "steamid", () => resolveSteamId(CHANNELS.steam, env), DAY);
  if (!steamid) return null;
  const response = await fetch(`${STEAM_API}/ISteamUser/GetPlayerSummaries/v2/?` + new URLSearchParams({
    key: env.STEAM_API_KEY, steamids: steamid,
  }));
  if (!response.ok) throw new Error(`GetPlayerSummaries: HTTP ${response.status}`);
  const player = (await response.json())?.response?.players?.[0];
  if (!player) return null;
  return {
    online: Number(player.personastate) > 0,
    playing: player.gameextrainfo ? String(player.gameextrainfo) : null,
    appid: player.gameid ? Number(player.gameid) : null,
  };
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
  const headers = { "Access-Control-Allow-Methods": "GET, OPTIONS", Vary: "Origin" };
  if (allowed.includes(origin)) headers["Access-Control-Allow-Origin"] = origin;
  return headers;
}

function reply(body, status, headers) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...headers, "Content-Type": "application/json; charset=utf-8" },
  });
}
