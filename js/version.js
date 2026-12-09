/* version.js
   The site's version, always in the bottom-left corner of the window (plain text, not a link):
   <the last commit's date><its short hash><number of commits>, all together, shown as "v20261209879054b65" (sylent.eu's project cards show the same).

   Sites deployed by a GitHub workflow have it stamped into the script tag (data-version), so it's
   there at once and never asks anyone. Otherwise it's asked of GitHub's public API: kept for
   KEEP_MS in this browser (shared by every page and tab of the site), and the last answer is shown
   whenever GitHub can't answer (60 requests an hour per connection).

   Usage, at the end of the page: <script src="js/version.js" data-repo="sylentxd/cheevio"></script> */

(() => {
  "use strict";

  const KEEP_MS = 10 * 60 * 1000;
  const script = document.currentScript;
  const repo = script?.dataset.repo ?? "";
  const VERSION = /^\d{8}[0-9a-f]{7}\d+$/;

  function show(text) {
    if (!VERSION.test(text)) return;
    const version = document.createElement("div");
    version.className = "site-version";
    version.textContent = `v${text}`;
    document.body.appendChild(version);
  }

  // Stamped when deployed.
  if (script?.dataset.version) return show(script.dataset.version);
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) return;

  const key = `version5:${repo}`;
  let kept = null;
  try { kept = JSON.parse(localStorage.getItem(key)); } catch { /* nothing kept, or storage unavailable */ }

  /** "20261209879054b65" for the default branch's latest commit; null when GitHub can't say. */
  async function ask() {
    const response = await fetch(`https://api.github.com/repos/${repo}/commits?per_page=1`);
    if (!response.ok) return null;
    const [commit] = await response.json();
    if (!/^[0-9a-f]{40}$/.test(commit?.sha ?? "")) return null;
    // One commit per page: the last page's number is the number of commits (no Link: just the one).
    const last = /[?&]page=(\d+)>; rel="last"/.exec(response.headers.get("Link") ?? "");
    const date = String(commit.commit?.committer?.date ?? "").slice(0, 10).replace(/-/g, "");   // "2026-12-09T…" → "20261209"
    return /^\d{8}$/.test(date) ? `${date}${commit.sha.slice(0, 7)}${last ? last[1] : 1}` : null;
  }

  if (kept?.text && Date.now() - kept.at < KEEP_MS) return show(kept.text);
  ask().catch(() => null).then((text) => {
    if (text && VERSION.test(text)) {
      try { localStorage.setItem(key, JSON.stringify({ text, at: Date.now() })); } catch { /* fine */ }
      show(text);
    } else if (kept?.text) {
      show(kept.text);   // GitHub didn't answer: the last version known
    }
  });
})();
