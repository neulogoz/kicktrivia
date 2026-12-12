#!/usr/bin/env node
/**
 * KickTrivia — daily transfers + matchday generator.
 *
 * Mirrors scripts/generate-quiz.mjs (same repo, same conventions):
 * GitHub Actions (ubuntu-latest, Node 22, NO dependencies), runs daily
 * 00:00 UTC (= 07:00 WIB), commits to main, Vercel auto-deploys.
 *
 * WHAT IT DOES
 * 1. Transfers — fetches real RSS feeds (BBC Sport football, BBC Premier
 *    League, Sky Sports Premier League, ESPN soccer). Every item keeps its
 *    original source title + source URL. Gemini (free tier, GEMINI_API_KEY
 *    secret — already in the repo) classifies each fetched item ONLY:
 *    is it transfer news? status rumor / negotiation / official? one
 *    sentence summary grounded in the fetched title + description.
 *    Gemini NEVER invents an item: code drops any output whose URL is not
 *    in the fetched feed, and any item whose status is not in the allowed
 *    set. If GEMINI_API_KEY is absent, a conservative rule classifier is
 *    used instead and items are marked "auto-classified (rules)".
 * 2. Fixtures + results — football-data.org v4 (free tier, 12 comps).
 *    Needs FOOTBALL_DATA_API_KEY (free key, user creates it at
 *    football-data.org/client/register, stored as a GitHub Secret).
 *    6 competitions (PL, La Liga, Serie A, Bundesliga, Ligue 1, UCL),
 *    one call each for a -7d..+7d window, split into results/fixtures
 *    in code. Kick-off times are shown in UK time (Europe/London).
 *    If the key is absent or the API fails, fixtures are SKIPPED and
 *    yesterday's matchday page stays live — never invented.
 * 3. Writes content/data/transfers.json + content/data/matchday.json,
 *    renders transfers/index.html + matchday/index.html from the
 *    templates in scripts/templates/, updates sitemap.xml (adds
 *    /transfers/ if missing), and refreshes predictor/index.html with
 *    the coming weekend's 5 biggest fixtures when API data is present
 *    (KickTrivia's scoreline picks are CLEARED for any changed fixture
 *    — a pick is an opinion and is never invented by the generator).
 *
 * FAILURE BEHAVIOUR (deliberate): any failed source is skipped, never
 * faked. Exit code is 0 with a SKIP log when nothing could be updated,
 * so the workflow does not fail the day and yesterday's pages stay up.
 * Exit code 1 only on a bug (bad template, unwritable files).
 *
 * Local test hooks (never set in Actions):
 *   KICKTRIVIA_ROOT=<path>   point at a site tree (default: repo root)
 *   RSS_FIXTURE_DIR=<path>   read RSS XML from local files instead of
 *                            fetching (proves parsing/classification
 *                            without network). Files: bbc-football.xml,
 *                            bbc-pl.xml, sky2.xml, espn.xml
 *   FIXTURE_JSON=<path>      read fixtures/results from a local JSON
 *                            file shaped like content/data/matchday.json
 *                            (proves rendering without an API key)
 *   NO_GEMINI=1              force the rule classifier (no API call)
 *
 * Content rules (enforced in prompt AND in code):
 * - English, global audience (US/UK Tier 1). Never address readers as
 *   US or UK fans, never limit content to one country.
 * - NEVER invent a transfer, score, fixture or kick-off time.
 * - Every transfer item: status rumor / negotiation / official + named
 *   trusted source + source URL (verbatim from the feed).
 * - "Gossip"/"Papers"/"Transfer Centre LIVE" items are rumours, never
 *   official, even if the headline sounds certain.
 * - No stolen highlights, no illegal streams. Only official broadcast /
 *   league / club YouTube links, and those are added by a human — this
 *   script never writes a YouTube URL. The highlights section of the
 *   matchday page is preserved verbatim between its markers.
 * - No Indonesia league in the default set.
 * - Adsterra placeholder comments in the templates are sacred: the
 *   generator reproduces them verbatim and never pastes ad code.
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SITE_URL = "https://kicktrivia-teal.vercel.app";
const MODEL = "gemini-3.5-flash-lite";
const GEMINI_URL = `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`;

// Competitions on football-data.org's free tier, same six as /standings/.
const COMPETITIONS = [
  { code: "PL", name: "Premier League", short: "England" },
  { code: "PD", name: "La Liga", short: "Spain" },
  { code: "SA", name: "Serie A", short: "Italy" },
  { code: "BL1", name: "Bundesliga", short: "Germany" },
  { code: "FL1", name: "Ligue 1", short: "France" },
  { code: "CL", name: "UEFA Champions League", short: "Champions League" },
];

const RSS_FEEDS = [
  { id: "bbc-football", source: "BBC Sport", url: "https://feeds.bbci.co.uk/sport/football/rss.xml" },
  { id: "bbc-pl", source: "BBC Sport", url: "https://feeds.bbci.co.uk/sport/football/premier-league/rss.xml" },
  { id: "sky-pl", source: "Sky Sports", url: "https://www.skysports.com/rss/0,20514,11661,00.xml" },
  { id: "espn", source: "ESPN", url: "https://www.espn.com/espn/rss/soccer/news" },
];

const TRANSFER_KEYWORDS =
  /transfer|sign(s|ing|ed)?\b|join(s|ing|ed)?\b|deal\b|bid\b|offer\b|loan\b|contract|pursuit|approach|negotiat|gossip|papers|re-sign|recall|eye(s|ing)?\b|target(s|ing)?\b|move\b|departure|exit\b/i;
const GOSSIP_HINT = /gossip|papers|paper talk|transfer centre/i;
// Headlines that trip the transfer keywords but are NOT player transfers
// (staff appointments, league rules, format changes). Gemini drops these
// in production; the rule fallback drops them too.
const NOT_TRANSFER = /director of football|sporting director|foreign player limit|salary cap|format change|rule change|ownership|takeover|live!|live blog|early signs|life as a/i;
// "signs" also means "indications" ("early signs impressive") — the
// "early signs" guard above stops that false positive. The rule
// classifier is deliberately coarse; Gemini (production) reads the full
// description and drops feature/analysis pieces the rules let through.
const MAX_TRANSFER_ITEMS = 8;
const TRANSFER_KEEP_DAYS = 14;

const ROOT = process.env.KICKTRIVIA_ROOT
  ? path.resolve(process.env.KICKTRIVIA_ROOT)
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const today = new Date().toISOString().slice(0, 10); // UTC date; 00:00 UTC = 07:00 WIB

function log(...args) { console.log("[generate-content]", ...args); }
function warn(...args) { console.warn("[generate-content] WARNING:", ...args); }
function fail(msg) { console.error("[generate-content] ERROR:", msg); process.exit(1); }

function escHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
function stripTags(s) {
  return String(s ?? "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}
function stripCdata(s) {
  return String(s ?? "").replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").trim();
}
function decodeEntities(s) {
  // RSS links arrive XML-escaped ("&amp;"); decode BEFORE escHtml runs
  // at render time, otherwise "&" becomes "&amp;amp;" in the page.
  return String(s ?? "")
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'");
}
function normText(s) {
  return String(s || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}
function longDate(iso) {
  return new Date(iso + "T00:00:00Z").toLocaleDateString("en-GB", {
    day: "numeric", month: "long", year: "numeric", timeZone: "UTC",
  });
}
function ukTime(isoUtc) {
  return new Date(isoUtc).toLocaleTimeString("en-GB", {
    hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Europe/London",
  });
}
function ukDay(isoUtc) {
  return new Date(isoUtc).toLocaleDateString("en-GB", {
    weekday: "long", day: "numeric", month: "long", timeZone: "Europe/London",
  });
}
function addDays(iso, n) {
  const d = new Date(iso + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
async function readJsonIfExists(p) {
  try { return JSON.parse(await fs.readFile(p, "utf8")); } catch { return null; }
}
async function writeFile(p, content) {
  await fs.mkdir(path.dirname(p), { recursive: true });
  await fs.writeFile(p, content, "utf8");
}

// ---------------------------------------------------------------- RSS ----
function parseRss(xml, feed) {
  const items = [];
  const blocks = String(xml).match(/<item>[\s\S]*?<\/item>/g) || [];
  for (const b of blocks) {
    const tag = (name) => {
      // Match <name>…</name> or <name attr="…">…</name>, case-insensitive.
      const re = new RegExp("<" + name + "[^>]*>([\\s\\S]*?)</" + name + ">", "i");
      const m = b.match(re);
      // CDATA first: stripTags would otherwise eat the whole CDATA
      // block (it looks like one big "<...>" tag). Entities last-but-one:
      // decode "&amp;" here so escHtml at render time does not double it.
      return m ? decodeEntities(stripTags(stripCdata(m[1]))) : "";
    };
    const title = tag("title");
    const link = tag("link");
    const description = tag("description");
    const pubDate = tag("pubDate");
    if (!title || !link) continue;
    items.push({
      id: `${feed.id}:${normText(title).slice(0, 60)}`,
      title, link, description, pubDate,
      source: feed.source, feedId: feed.id,
    });
  }
  return items;
}

async function fetchText(url, timeoutMs = 20000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: { "User-Agent": "KickTriviaBot/1.0 (+https://kicktrivia-teal.vercel.app/)", Accept: "application/rss+xml, application/xml, text/xml" },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } finally { clearTimeout(t); }
}

async function fetchAllRss() {
  const all = [];
  const fixtureDir = process.env.RSS_FIXTURE_DIR;
  for (const feed of RSS_FEEDS) {
    try {
      let xml;
      if (fixtureDir) {
        const file = feed.id === "sky-pl" ? "sky2.xml" : `${feed.id}.xml`;
        xml = await fs.readFile(path.join(fixtureDir, file), "utf8");
        log(`RSS ${feed.id}: read local fixture (${file})`);
      } else {
        xml = await fetchText(feed.url);
        log(`RSS ${feed.id}: fetched ${xml.length} bytes`);
      }
      const items = parseRss(xml, feed);
      log(`RSS ${feed.id}: ${items.length} items`);
      all.push(...items);
    } catch (e) {
      warn(`RSS ${feed.id} failed (${e.message}) — continuing with other feeds`);
    }
  }
  return all;
}

// ------------------------------------------------------- classification --
function classifyByRules(item) {
  const title = item.title;
  const gossip = GOSSIP_HINT.test(title) || /gossip/i.test(item.description || "");
  if (gossip) return { status: "rumor", isTransfer: true };
  if (/signs?\s+(a\s+)?new\s+contract|signs?\s+.*until\s+\d{4}|extends?\s+.*contract|completes?\s+.*(move|signing)|joins?\s+\w+\s+(on|from)|confirmed/i.test(title)) {
    return { status: "official", isTransfer: true };
  }
  if (/in talks|negotiat|bid|offer|approach|in discussions/i.test(title)) {
    return { status: "negotiation", isTransfer: true };
  }
  return { status: "rumor", isTransfer: true };
}

async function classifyWithGemini(items) {
  const key = process.env.GEMINI_API_KEY;
  if (!key || process.env.NO_GEMINI === "1") {
    log("Gemini: no key (or NO_GEMINI=1) — using conservative rule classifier");
    return new Map(items.map((it) => [it.id, { ...classifyByRules(it), method: "rules" }]));
  }
  const input = items.map((it) => ({
    id: it.id, title: it.title, description: (it.description || "").slice(0, 300),
    source: it.source, pubDate: it.pubDate,
  }));
  const prompt = [
    `You classify football news items for KickTrivia, a football quiz site. Output ONLY valid JSON, no markdown, no explanation.`,
    ``,
    `FACT RULES — break these and the item is rejected:`,
    `- Use ONLY what is in the title/description given. NEVER invent a player, club, fee, date or status. If the item is not about a transfer (signing, contract, loan, bid, departure), set isTransfer=false.`,
    `- Status must be exactly one of: "rumor" (gossip, paper talk, "eyeing", "linked with", "could move"), "negotiation" (talks, bid, offer, approach, in discussions), "official" (signed, completed, confirmed, announced by the club — ONLY when the headline itself says so).`,
    `- "Gossip", "Papers" and "Transfer Centre LIVE" items are ALWAYS "rumor", even if the headline sounds certain.`,
    `- summary: ONE sentence, in your own words, grounded only in the title/description. Do not add facts that are not in the input. Do not include any URL.`,
    `- player: the main player name if named in the headline, else "". clubs: club names named in the headline, else [].`,
    ``,
    `Items:`,
    JSON.stringify(input),
    ``,
    `JSON SCHEMA (exact keys): {"items":[{"id":"...","isTransfer":true,"status":"rumor|negotiation|official","player":"","clubs":[],"summary":"..."}]}`,
  ].join("\n");
  const res = await fetch(GEMINI_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": key },
    body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { temperature: 0 } }),
  });
  if (!res.ok) throw new Error(`Gemini HTTP ${res.status}`);
  const data = await res.json();
  const text = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("") || "";
  const jsonText = text.replace(/```json|```/g, "").trim();
  const parsed = JSON.parse(jsonText);
  const byId = new Map(items.map((it) => [it.id, it]));
  const out = new Map();
  for (const r of parsed.items || []) {
    const orig = byId.get(r.id);
    if (!orig) { warn(`Gemini returned unknown id ${r.id} — dropped`); continue; }
    if (!["rumor", "negotiation", "official"].includes(r.status)) continue;
    out.set(r.id, {
      isTransfer: r.isTransfer === true,
      status: r.status,
      player: String(r.player || "").slice(0, 80),
      clubs: Array.isArray(r.clubs) ? r.clubs.map(String).slice(0, 3) : [],
      summary: String(r.summary || "").slice(0, 280),
      method: "gemini",
    });
  }
  return out;
}

// ------------------------------------------------------------- fixtures ---
async function fetchFixtures() {
  const key = process.env.FOOTBALL_DATA_API_KEY;
  if (process.env.FIXTURE_JSON) {
    const data = await readJsonIfExists(process.env.FIXTURE_JSON);
    if (data) { log("Fixtures: read local FIXTURE_JSON"); return { ...data, source: "test-fixture" }; }
  }
  if (!key) {
    log("Fixtures: no FOOTBALL_DATA_API_KEY — skipping fixtures (page keeps yesterday's data)");
    return null;
  }
  const from = addDays(today, -7);
  const to = addDays(today, 7);
  const fixtures = [];
  const results = [];
  for (const comp of COMPETITIONS) {
    try {
      const url = `https://api.football-data.org/v4/competitions/${comp.code}/matches?dateFrom=${from}&dateTo=${to}`;
      const res = await fetch(url, { headers: { "X-Auth-Token": key } });
      if (!res.ok) {
        warn(`football-data.org ${comp.code}: HTTP ${res.status} — skipping this competition`);
        continue;
      }
      const data = await res.json();
      for (const m of data.matches || []) {
        const row = {
          competition: comp.name, competitionShort: comp.short,
          utcDate: m.utcDate, status: m.status,
          matchday: m.matchday ?? null, stage: m.stage || null,
          home: m.homeTeam?.name || "?", away: m.awayTeam?.name || "?",
          homeShort: m.homeTeam?.shortName || m.homeTeam?.tla || "",
          awayShort: m.awayTeam?.shortName || m.awayTeam?.tla || "",
          homeScore: m.score?.fullTime?.home ?? null,
          awayScore: m.score?.fullTime?.away ?? null,
        };
        if (m.status === "FINISHED") results.push(row);
        else if (["TIMED", "SCHEDULED"].includes(m.status)) fixtures.push(row);
      }
      log(`football-data.org ${comp.code}: ${(data.matches || []).length} matches in window`);
      await new Promise((r) => setTimeout(r, 7000)); // stay under 10 req/min
    } catch (e) {
      warn(`football-data.org ${comp.code} failed (${e.message}) — skipping`);
    }
  }
  if (fixtures.length === 0 && results.length === 0) {
    warn("Fixtures: API returned nothing usable — skipping");
    return null;
  }
  fixtures.sort((a, b) => String(a.utcDate).localeCompare(String(b.utcDate)));
  results.sort((a, b) => String(b.utcDate).localeCompare(String(a.utcDate)));
  return { generatedAt: today, source: "football-data.org", fixtures, results };
}

// ------------------------------------------------------------- rendering --
function statusLabel(s) {
  return { rumor: "Rumour", negotiation: "Negotiation", official: "Official" }[s] || s;
}
function statusClass(s) { return `status-${s}`; }

function renderTransferItems(items) {
  if (!items.length) {
    return `<p>No transfer news in the last 24 hours from our sources. Check back tomorrow at 07:00 WIB — the page updates every morning.</p>`;
  }
  return items.map((it) => `
        <article class="transfer-card">
          <p class="transfer-meta"><span class="transfer-status ${statusClass(it.status)}">${escHtml(statusLabel(it.status))}</span> · ${escHtml(it.source)} · ${escHtml(it.pubDateShort || it.firstSeen || "")}</p>
          <h3>${escHtml(it.title)}</h3>
          <p>${escHtml(it.summary)}</p>
          <p><a href="${escHtml(it.sourceUrl)}" target="_blank" rel="noopener">Read the full story — ${escHtml(it.source)}</a></p>
        </article>`).join("\n");
}

function resultRow(r) {
  const when = `${ukDay(r.utcDate)}`;
  const score = (r.homeScore !== null && r.awayScore !== null) ? `${r.homeScore}–${r.awayScore}` : "–";
  return `<tr><td>${escHtml(when)}</td><td>${escHtml(r.home)} ${escHtml(score)} ${escHtml(r.away)}</td><td>${escHtml(r.competition)}</td></tr>`;
}

function renderFixturesSection(data) {
  if (!data || !data.fixtures?.length) {
    return `<p>Fixtures for the coming week are being updated. The last update was ${escHtml(data?.generatedAt || "unavailable")} — check back tomorrow at 07:00 WIB.</p>`;
  }
  const byComp = new Map();
  for (const f of data.fixtures) {
    if (!byComp.has(f.competition)) byComp.set(f.competition, []);
    byComp.get(f.competition).push(f);
  }
  let html = `<p>All kick-off times are UK time. Fixtures are updated every morning from football-data.org.</p>`;
  for (const [comp, list] of byComp) {
    html += `<h3>${escHtml(comp)}</h3>\n        <div class="table-scroll"><table class="fixture-table">\n          <tr><th>Kick-off (UK)</th><th>Match</th></tr>\n`;
    for (const f of list) {
      html += `          <tr><td>${escHtml(ukDay(f.utcDate))} · ${escHtml(ukTime(f.utcDate))}</td><td>${escHtml(f.home)} v ${escHtml(f.away)}</td></tr>\n`;
    }
    html += `        </table></div>\n`;
  }
  return html;
}

function renderResultsSection(data) {
  if (!data || !data.results?.length) return `<p>No finished matches in the last 7 days from our data source yet.</p>`;
  let html = `<div class="table-scroll"><table class="fixture-table">\n          <tr><th>Date</th><th>Result</th><th>Competition</th></tr>\n`;
  for (const r of data.results.slice(0, 30)) html += `          ${resultRow(r)}\n`;
  return html + `        </table></div>`;
}

function replaceSection(html, startMarker, endMarker, replacement) {
  const start = html.indexOf(startMarker);
  const end = html.indexOf(endMarker);
  if (start === -1 || end === -1 || end < start) return null;
  return html.slice(0, start + startMarker.length) + "\n" + replacement + "\n        " + html.slice(end);
}

// ------------------------------------------------------------- predictor --
// Refresh the 5 biggest upcoming Premier League fixtures on
// predictor/index.html. The KickTrivia scoreline picks are CLEARED only
// for a fixture that is new to the page: a pick is an opinion and is
// never invented here, but it must survive while its fixture stays.
async function refreshPredictor(fixtureData) {
  if (!fixtureData?.fixtures?.length) return false;
  const p = path.join(ROOT, "predictor", "index.html");
  let html;
  try { html = await fs.readFile(p, "utf8"); } catch { return false; }
  // football-data.org names carry suffixes ("Liverpool FC",
  // "AFC Bournemouth"); the page uses short names, so normalize before
  // ranking or comparing — exact matching silently ranked nothing.
  const short = (s) => String(s || "").replace(/^AFC /, "").replace(/ (FC|AFC)$/, "");
  const labelOf = (f) => `${short(f.home)} v ${short(f.away)}`;
  const BIG6 = ["Arsenal", "Chelsea", "Liverpool", "Manchester City", "Manchester United", "Tottenham Hotspur"];
  const bigCount = (f) => (BIG6.includes(short(f.home)) ? 1 : 0) + (BIG6.includes(short(f.away)) ? 1 : 0);
  const plAll = fixtureData.fixtures.filter((f) => f.competition === "Premier League");
  const cards = [...html.matchAll(/<article class="pred-match"[\s\S]*?<\/article>/g)];
  if (cards.length !== 5) {
    log(`Predictor: ${cards.length} cards on page, expected 5 — leaving predictor unchanged (manual update needed)`);
    return false;
  }
  // Existing cards by fixture label, so a pick follows its fixture.
  const existing = new Map();
  for (const m of cards) {
    const raw = (m[0].match(/data-label="([^"]*)"/) || [])[1];
    // Attribute values are HTML-escaped ("Brighton &amp; Hove Albion");
    // decode so they compare equal to labelOf() output.
    const label = raw && raw.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'");
    if (label) existing.set(label, m[0]);
  }
  // Keep the current five while any of them is still upcoming: the
  // weekend set and its manually-set picks must not churn mid-weekend
  // (re-ranking nightly replaced fixtures and cleared every pick).
  // Re-select the 5 biggest only once all five have been played.
  const known = new Set([...plAll,
    ...(fixtureData.results || []).filter((r) => r.competition === "Premier League"),
  ].map(labelOf));
  const upcomingByLabel = new Map(plAll.map((f) => [labelOf(f), f]));
  const currentLabels = [...existing.keys()];
  const keepCurrent = existing.size === cards.length
    && currentLabels.every((l) => known.has(l))
    && currentLabels.some((l) => upcomingByLabel.has(l));
  let pl;
  if (keepCurrent) {
    pl = currentLabels.map((l) => upcomingByLabel.get(l) || null);
  } else {
    pl = [...plAll]
      .sort((a, b) => bigCount(b) - bigCount(a) || String(a.utcDate).localeCompare(String(b.utcDate)))
      .slice(0, 5);
    if (pl.length < 5) { log("Predictor: fewer than 5 upcoming PL fixtures — leaving predictor unchanged"); return false; }
  }
  let changed = false;
  let out = html;
  for (let i = 0; i < pl.length; i++) {
    const f = pl[i];
    if (!f) continue; // already played: card stays exactly as it was
    const label = labelOf(f);
    const meta = `Premier League \u00b7 ${ukDay(f.utcDate)} \u00b7 ${ukTime(f.utcDate)} UK`;
    let card = cards[i][0];
    const orig = card;
    card = card.replace(/data-label="[^"]*"/, `data-label="${escHtml(label)}"`);
    card = card.replace(/<p class="pred-meta">[\s\S]*?<\/p>/, `<p class="pred-meta">${escHtml(meta)}</p>`);
    card = card.replace(/<p class="pred-teams">[\s\S]*?<\/p>/, `<p class="pred-teams">${escHtml(short(f.home))} <span class="pred-vs">v</span> ${escHtml(short(f.away))}</p>`);
    let side = 0;
    card = card.replace(/<div class="pred-team-pick"><span>[^<]*<\/span>/g, () =>
      `<div class="pred-team-pick"><span>${escHtml(short(side++ === 0 ? f.home : f.away))}</span>`);
    side = 0;
    card = card.replace(/aria-label="One (fewer|more) goal for [^"]*"/g, (m, w) =>
      `aria-label="One ${w} goal for ${escHtml(short(side++ < 2 ? f.home : f.away))}"`);
    const prev = existing.get(label);
    if (prev) {
      // Same fixture as before: keep its pick exactly as set.
      const oh = (prev.match(/data-our-home="([^"]*)"/) || [])[1] ?? "";
      const oa = (prev.match(/data-our-away="([^"]*)"/) || [])[1] ?? "";
      const our = (prev.match(/<p class="pred-our"[^>]*>[\s\S]*?<\/p>/) || [])[0];
      card = card.replace(/data-our-home="[^"]*"/, `data-our-home="${oh}"`);
      card = card.replace(/data-our-away="[^"]*"/, `data-our-away="${oa}"`);
      if (our) card = card.replace(/<p class="pred-our"[^>]*>[\s\S]*?<\/p>/, our);
    } else {
      // New fixture: clear the pick until it is set manually.
      card = card.replace(/data-our-home="[^"]*"/, `data-our-home=""`);
      card = card.replace(/data-our-away="[^"]*"/, `data-our-away=""`);
      card = card.replace(/<p class="pred-our"[^>]*>[\s\S]*?<\/p>/, `<p class="pred-our">KickTrivia's pick for this match is coming soon \u2014 check back before kick-off.</p>`);
    }
    if (card !== orig) { changed = true; out = out.replace(orig, card); }
  }
  if (!changed) return false;
  if (!keepCurrent) {
    const title = `Score Predictor: Premier League \u2014 ${escHtml(ukDay(pl[0].utcDate))} | KickTrivia`;
    out = out.replace(/<title>[^<]*<\/title>/, `<title>${title}</title>`);
    out = out.replace(/<h1>[^<]*<\/h1>/, `<h1>Score Predictor: Premier League \u2014 ${escHtml(ukDay(pl[0].utcDate))}</h1>`);
  }
  await writeFile(p, out);
  log(`Predictor: refreshed ${pl.filter(Boolean).length} fixtures (picks kept for unchanged fixtures, cleared for new ones)`);
  return true;
}

// ----------------------------------------------------------------- main ---
async function main() {
  let updatedTransfers = false;
  let updatedFixtures = false;
  let updatedPredictor = false;

  // ---- 1. Transfers from real RSS ----
  const fetched = await fetchAllRss();
  const seenUrls = new Set(fetched.map((i) => i.link));
  const candidates = [];
  const seenTitles = new Set();
  for (const it of fetched) {
    // Title must carry the transfer signal. Matching on the description
    // alone pulled in features/analysis that merely mention a transfer
    // (e.g. "How Rice became a £105m bargain"). Gemini in production
    // judges title + description and drops those; the rule fallback
    // needs the stricter title test to stay honest.
    if (!TRANSFER_KEYWORDS.test(it.title)) continue;
    if (NOT_TRANSFER.test(it.title)) continue;
    const key = normText(it.title);
    if (seenTitles.has(key)) continue;
    seenTitles.add(key);
    candidates.push(it);
  }
  // Newest first (RSS is roughly newest-first per feed; sort by pubDate).
  candidates.sort((a, b) => new Date(b.pubDate || 0) - new Date(a.pubDate || 0));
  const shortlist = candidates.slice(0, 12);
  log(`Transfers: ${fetched.length} RSS items, ${candidates.length} transfer-related, shortlist ${shortlist.length}`);

  const transfersPath = path.join(ROOT, "content", "data", "transfers.json");
  const prevTransfers = (await readJsonIfExists(transfersPath)) || { items: [] };
  const prevByUrl = new Map((prevTransfers.items || []).map((i) => [i.sourceUrl, i]));

  if (shortlist.length > 0) {
    let classified;
    try {
      classified = await classifyWithGemini(shortlist);
    } catch (e) {
      warn(`Gemini classification failed (${e.message}) — keeping yesterday's transfers page`);
      classified = null;
    }
    if (classified) {
      const fresh = [];
      for (const it of shortlist) {
        const c = classified.get(it.id);
        if (!c || !c.isTransfer) continue;
        if (!seenUrls.has(it.link)) continue; // URL must come from the fetched feed
        if (!["rumor", "negotiation", "official"].includes(c.status)) continue;
        const prev = prevByUrl.get(it.link);
        fresh.push({
          title: it.title,
          summary: c.summary || (it.description || "").slice(0, 200),
          status: c.status,
          source: it.source,
          sourceUrl: it.link,
          player: c.player || "",
          clubs: c.clubs || [],
          firstSeen: prev?.firstSeen || today,
          published: (it.pubDate ? new Date(it.pubDate).toISOString().slice(0, 10) : today),
          classifiedBy: c.method || "gemini",
        });
      }
      // Merge with previous items (keep up to 14 days), dedupe by URL.
      const merged = new Map();
      for (const it of fresh) merged.set(it.sourceUrl, it);
      for (const it of prevTransfers.items || []) {
        if (merged.size >= MAX_TRANSFER_ITEMS) break;
        if (merged.has(it.sourceUrl)) continue;
        if (it.firstSeen && it.firstSeen < addDays(today, -TRANSFER_KEEP_DAYS)) continue;
        merged.set(it.sourceUrl, it);
      }
      const items = [...merged.values()].slice(0, MAX_TRANSFER_ITEMS);
      const data = { generatedAt: today, source: "BBC Sport / Sky Sports / ESPN RSS", items };
      await writeFile(transfersPath, JSON.stringify(data, null, 2) + "\n");
      updatedTransfers = true;
      log(`Transfers: wrote ${items.length} items (${fresh.length} fresh today)`);

      // Render the transfers page from its template.
      const tplPath = path.join(ROOT, "scripts", "templates", "transfers.html");
      let tpl;
      try { tpl = await fs.readFile(tplPath, "utf8"); } catch { tpl = null; }
      if (tpl) {
        const itemsHtml = renderTransferItems(items);
        const rendered = tpl
          .replace("<!-- TRANSFERS-ITEMS -->", itemsHtml)
          .replaceAll("{{UPDATED}}", longDate(today));
        await writeFile(path.join(ROOT, "transfers", "index.html"), rendered);
        log("Transfers: rendered transfers/index.html");
      } else {
        warn("Transfers: scripts/templates/transfers.html not found — JSON written, page not rendered");
      }
    }
  } else {
    log("Transfers: no transfer items in today's feeds — keeping yesterday's page");
  }

  // ---- 2. Fixtures + results from football-data.org ----
  const fixtureData = await fetchFixtures();
  if (fixtureData) {
    const data = {
      generatedAt: today,
      source: fixtureData.source,
      fixtures: fixtureData.fixtures || [],
      results: fixtureData.results || [],
    };
    await writeFile(path.join(ROOT, "content", "data", "matchday.json"), JSON.stringify(data, null, 2) + "\n");
    updatedFixtures = true;
    log(`Fixtures: wrote ${data.fixtures.length} upcoming, ${data.results.length} results`);

    const tplPath = path.join(ROOT, "scripts", "templates", "matchday.html");
    let tpl;
    try { tpl = await fs.readFile(tplPath, "utf8"); } catch { tpl = null; }
    if (tpl) {
      let rendered = tpl;
      const fx = replaceSection(rendered, "<!-- FIXTURES-START -->", "<!-- FIXTURES-END -->", renderFixturesSection(data));
      if (fx) rendered = fx; else warn("Matchday: FIXTURES markers not found in template");
      const rs = replaceSection(rendered, "<!-- RESULTS-START -->", "<!-- RESULTS-END -->", renderResultsSection(data));
      if (rs) rendered = rs; else warn("Matchday: RESULTS markers not found in template");
      rendered = rendered.replaceAll("{{UPDATED}}", longDate(today));
      rendered = rendered.replace(/<title>[^<]*<\/title>/, `<title>Matchday: Fixtures, Results &amp; Highlights | KickTrivia</title>`);
      await writeFile(path.join(ROOT, "matchday", "index.html"), rendered);
      log("Fixtures: rendered matchday/index.html (highlights section preserved by markers)");
    } else {
      warn("Fixtures: scripts/templates/matchday.html not found — JSON written, page not rendered");
    }
    updatedPredictor = await refreshPredictor(data);
  } else {
    log("Fixtures: skipped — matchday page keeps yesterday's data");
  }

  // ---- 3. Sitemap: add /transfers/ if missing ----
  const sitemapPath = path.join(ROOT, "sitemap.xml");
  try {
    let sm = await fs.readFile(sitemapPath, "utf8");
    if (!sm.includes("/transfers/")) {
      sm = sm.replace("</urlset>",
        `  <url><loc>${SITE_URL}/transfers/</loc><lastmod>${today}</lastmod><changefreq>daily</changefreq><priority>0.8</priority></url>\n</urlset>`);
      await writeFile(sitemapPath, sm);
      log("Sitemap: added /transfers/");
    }
    // Bump lastmod on pages we updated.
    if (updatedFixtures) sm = (await fs.readFile(sitemapPath, "utf8")).replace(
      /(<loc>https:\/\/kicktrivia-teal\.vercel\.app\/matchday\/<\/loc><lastmod>)[^<]+/,
      `$1${today}`);
    if (updatedTransfers) sm = (await fs.readFile(sitemapPath, "utf8")).replace(
      /(<loc>https:\/\/kicktrivia-teal\.vercel\.app\/transfers\/<\/loc><lastmod>)[^<]+/,
      `$1${today}`);
    await writeFile(sitemapPath, sm);
  } catch (e) {
    warn(`Sitemap update failed (${e.message}) — non-fatal`);
  }

  log(`Done. transfers=${updatedTransfers ? "updated" : "skipped"} fixtures=${updatedFixtures ? "updated" : "skipped"} predictor=${updatedPredictor ? "updated" : "unchanged"}`);
  if (!updatedTransfers && !updatedFixtures) {
    log("SKIP: nothing could be updated today — yesterday's pages stay live, no invented data published.");
  }
}

main().catch((e) => fail(e.message || String(e)));
