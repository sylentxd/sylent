/* sylent.eu: spotify-token.mjs — run once, on your own computer, to get the Spotify refresh token.

   The status Worker can only see what's playing on Spotify with your permission. This script asks
   for it: it opens Spotify's "allow this app" page, catches Spotify's answer on
   http://127.0.0.1:8888/callback (the Redirect URI set in your Spotify app), swaps it for a refresh
   token and prints it, with the commands that store everything as Worker secrets.

   Run it in this folder:   node spotify-token.mjs
   It asks for your app's Client ID and Client secret (Spotify dashboard → your app → Settings), or
   reads them from the SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET environment variables. They are
   sent only to Spotify, never saved by this script. Only Node's own modules: nothing to install. */

import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { createInterface } from "node:readline/promises";
import { exec } from "node:child_process";

const REDIRECT = "http://127.0.0.1:8888/callback";
const SCOPE = "user-read-currently-playing";   // only "what's playing now": nothing else on the account

const ask = async (question) => {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = (await rl.question(question)).trim();
  rl.close();
  return answer;
};

const clientId = process.env.SPOTIFY_CLIENT_ID || await ask("Client ID: ");
const clientSecret = process.env.SPOTIFY_CLIENT_SECRET || await ask("Client secret: ");
if (!clientId || !clientSecret) {
  console.error("Both are needed: Spotify dashboard → your app → Settings.");
  process.exit(1);
}

const state = randomBytes(16).toString("hex");   // so only Spotify's answer to this request is taken
const authorize = "https://accounts.spotify.com/authorize?" + new URLSearchParams({
  response_type: "code", client_id: clientId, scope: SCOPE, redirect_uri: REDIRECT, state,
});

const server = createServer(async (request, response) => {
  const url = new URL(request.url, REDIRECT);
  if (url.pathname !== "/callback") { response.writeHead(404).end(); return; }
  const done = (message) => {
    response.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" }).end(message);
    server.close();
  };
  if (url.searchParams.get("state") !== state) return done("This answer wasn't for this request. Run the script again.");
  if (url.searchParams.get("error")) return done(`Spotify said: ${url.searchParams.get("error")}. Run the script again.`);

  const answer = await fetch("https://accounts.spotify.com/api/token", {
    method: "POST",
    headers: {
      Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({ grant_type: "authorization_code", code: url.searchParams.get("code") ?? "", redirect_uri: REDIRECT }),
  });
  const data = await answer.json().catch(() => ({}));
  if (!answer.ok || !data.refresh_token) {
    console.error("\nSpotify didn't give a token:", data.error_description || data.error || `HTTP ${answer.status}`);
    console.error("Check the Client ID and secret, and that the app's Redirect URI is exactly", REDIRECT);
    return done("Something went wrong: see the terminal.");
  }

  console.log("\nDone. Your refresh token (keep it private, like a password):\n");
  console.log(data.refresh_token);
  console.log("\nNow store the three secrets in the Worker (in this folder), pasting each when asked:\n");
  console.log("  npx.cmd wrangler secret put SPOTIFY_CLIENT_ID");
  console.log("  npx.cmd wrangler secret put SPOTIFY_CLIENT_SECRET");
  console.log("  npx.cmd wrangler secret put SPOTIFY_REFRESH_TOKEN\n");
  done("All set: go back to the terminal. You can close this tab.");
});

server.listen(8888, "127.0.0.1", () => {
  console.log("\nOpening Spotify to allow the app. If no browser opens, open this yourself:\n");
  console.log(authorize + "\n");
  const opener = process.platform === "win32" ? `start "" "${authorize}"`
    : process.platform === "darwin" ? `open "${authorize}"` : `xdg-open "${authorize}"`;
  exec(opener, () => {});
  console.log("Waiting for Spotify…");
});
