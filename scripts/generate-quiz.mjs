#!/usr/bin/env node
/**
 * KickTrivia — daily quiz generator.
 *
 * Runs in GitHub Actions (ubuntu-latest, Node 22, no dependencies).
 * 1. Picks the next unpublished topic from the 30-day pack queue
 *    (content/orders.json holds the orders; the queue below follows the
 *    pack's day-by-day calendar).
 * 2. Asks Gemini (free tier) for ONE quiz: 10 questions, 4 options each,
 *    correct answer + one-line fact, plus title/slug/meta/intro text.
 *    The API key comes from the GEMINI_API_KEY environment variable
 *    (GitHub Secret in Actions). It is never printed or stored.
 * 3. Validates the JSON strictly (schema, 10 questions, unique options,
 *    no repeated questions vs. already-published quizzes, unique slug).
 * 4. Writes content/quizzes/<slug>.json and the matching quiz page
 *    quiz/<slug>/index.html, prepends a card to the homepage grid and
 *    to quizzes/index.html, and adds the URL to sitemap.xml.
 * 5. Exports QUIZ_SLUG / QUIZ_TITLE to $GITHUB_ENV for the commit step.
 *
 * Local test hook (never set in Actions): QUIZ_FIXTURE=<path-to-json>
 * makes the script read the quiz from a local JSON file instead of
 * calling Gemini, so the page/archive/sitemap logic can be verified
 * without spending an API call. KICKTRIVIA_ROOT=<path> points the
 * script at a different site tree (default: the repo root, i.e. the
 * parent directory of this script).
 *
 * Content rules (enforced in the prompt AND in code):
 * - English, global audience (primary markets: US/UK Tier 1). Only established, verifiable
 *   facts — no invented statistics, records, dates, quotes, or
 *   transfer news. A transfer question must state whether the news
 *   is a rumor, a negotiation, or official, and name its source.
 * - No stolen highlights, no illegal streams, no adult ads.
 * - Adsterra placeholder comments in the page template are sacred:
 *   the generator reproduces them verbatim and never pastes ad code.
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SITE_URL = "https://kicktrivia-teal.vercel.app";
const MODEL = "gemini-3.5-flash-lite";
const GEMINI_URL = `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`;
const QUESTIONS_PER_QUIZ = 10;
const SECONDS_PER_QUESTION = 20;

const LEVELS = [
  { label: "Bench Warmer", min: 0, max: 3, message: "You watch the big games — time to watch a few more." },
  { label: "Regular Fan", min: 4, max: 6, message: "Solid knowledge. The hard quizzes below will push you further." },
  { label: "Super Fan", min: 7, max: 8, message: "You really know your football. Most fans stop below you." },
  { label: "Living Legend", min: 9, max: 10, message: "Almost nobody scores this high. Share your score and challenge a friend." },
];

// Entertainment quizzes must not get football level copy (the movie
// quiz shipped with "Bench Warmer / You really know your football").
const ENTERTAINMENT_LEVELS = [
  { label: "Casual Fan", min: 0, max: 3, message: "You catch the big releases — time for a marathon." },
  { label: "Pop Culture Fan", min: 4, max: 6, message: "Solid knowledge. The hard quizzes below will push you further." },
  { label: "Super Fan", min: 7, max: 8, message: "You really know your pop culture. Most fans stop below you." },
  { label: "Pop Culture Legend", min: 9, max: 10, message: "Almost nobody scores this high. Share your score and challenge a friend." },
];

function levelsFor(category) {
  return category === "Entertainment" ? ENTERTAINMENT_LEVELS : LEVELS;
}

// Topic queue in the 30-day pack's calendar order. Titles that embed a
// question count (e.g. "15 Star Players") are rewritten to 10, because
// every KickTrivia quiz has exactly 10 questions. Picture/personality
// formats from the pack are adapted to text trivia (no images, no
// personality scoring): the `angle` tells Gemini how.
const TOPICS = [
  { title: "Guess the Football Player by Emoji: 15 Star Players", category: "Football", topic: "Guess the football player", difficulty: "medium", angle: "Each question gives emoji clues for one famous player; the four options are player names. Use only world-famous players." },
  { title: "Guess the Movie From One Screenshot: 15 Hollywood Hits", category: "Entertainment", topic: "Guess the movie", difficulty: "medium", angle: "Describe one famous scene in words (no images exist on the page); the four options are movie titles. Use only widely known Hollywood films." },
  { title: "Premier League Quiz: 15 Questions Only Real Fans Can Answer", category: "Football", topic: "Premier League", difficulty: "medium", angle: "Mixed easy to hard Premier League trivia: records, scorers, title races, managers." },
  { title: "Guess the Song From the Lyrics: 15 Global Hits", category: "Entertainment", topic: "Guess the song", difficulty: "medium", angle: "Quote at most one short famous lyric line per question; the four options are song titles. Use only global hits." },
  { title: "Guess the Club by Its Badge: 20 Football Clubs", category: "Football", topic: "Guess the football club", difficulty: "medium", angle: "Describe each club badge in words (colours, animal, symbols, shape); the four options are club names. Use only well-known clubs." },
  { title: "How Well Do You Know Marvel Movies? 12-Question Quiz", category: "Entertainment", topic: "Marvel movies", difficulty: "medium", angle: "Marvel Cinematic Universe trivia: films, characters, actors, story moments." },
  { title: "Who Am I? Guess the Player From 3 Clues", category: "Football", topic: "Who am I football quiz", difficulty: "medium", angle: "Each question gives exactly three clues (career, club, record) about one player; the four options are player names." },
  { title: "90s Movies Quiz: How Much Do You Remember?", category: "Entertainment", topic: "90s movies", difficulty: "easy", angle: "Nostalgia trivia about famous 1990s films: quotes, characters, plots." },
  { title: "Champions League Quiz: Can You Score 10 out of 10?", category: "Football", topic: "Champions League", difficulty: "medium", angle: "European Cup / Champions League finals, records and top scorers." },
  { title: "How Well Do You Know Famous Movie Characters? 10 Questions", category: "Entertainment", topic: "Movie characters", difficulty: "medium", angle: "Knowledge quiz about iconic movie characters (not a personality quiz): who said it, who played them, which film." },
  { title: "How Well Do You Know the FIFA World Cup? 12 Questions", category: "Football", topic: "World Cup", difficulty: "medium", angle: "World Cup history and finals: winners, records, hosts, iconic moments." },
  { title: "Football Records Quiz: Fastest, Oldest and Most Expensive", category: "Football", topic: "Football records", difficulty: "hard", angle: "Record-breakers only: fastest goals, oldest players, biggest transfers with real figures." },
  { title: "Harry Potter Quiz: 15 Questions for Real Fans", category: "Entertainment", topic: "Harry Potter", difficulty: "medium", angle: "Harry Potter films and books trivia: characters, spells, houses, plot." },
  { title: "Football Positions Quiz: 10 Questions on Roles on the Pitch", category: "Football", topic: "Football positions", difficulty: "easy", angle: "Knowledge quiz about football positions and roles (not a personality quiz): what each position does, famous players in each role." },
  { title: "Finish the Song Lyric: Viral Hits Edition", category: "Entertainment", topic: "Finish the lyric", difficulty: "medium", angle: "Give the opening line of a viral hit; the four options complete it with a short lyric fragment." },
  { title: "El Clasico Quiz: Barcelona vs Real Madrid Trivia", category: "Football", topic: "El Clasico", difficulty: "medium", angle: "El Clasico rivalry trivia: scorers, results, records, iconic matches." },
  { title: "Guess the Singer by the Voice Description: Pop Stars Edition", category: "Entertainment", topic: "Guess the singer", difficulty: "medium", angle: "Describe a pop star's voice and style in words; the four options are singer names." },
  { title: "Guess the Player by His Celebration: 12 Famous Celebrations", category: "Football", topic: "Football celebrations", difficulty: "medium", angle: "Describe a famous goal celebration in words; the four options are player names." },
  { title: "Hardest Football Quiz Ever: Only 1 in 10 Fans Pass", category: "Football", topic: "Hard football quiz", difficulty: "hard", angle: "Genuinely hard questions only: obscure records, exact years, lesser-known facts — all still verifiable." },
];

const ROOT = process.env.KICKTRIVIA_ROOT
  ? path.resolve(process.env.KICKTRIVIA_ROOT)
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const today = new Date().toISOString().slice(0, 10); // UTC date; 00:00 UTC = 07:00 WIB

function log(...args) { console.log("[generate-quiz]", ...args); }
function fail(msg) { console.error("[generate-quiz] ERROR:", msg); process.exit(1); }

function escHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
function normText(s) {
  // Collapse punctuation/whitespace only. Emoji and accented letters are
  // KEPT: emoji-clue questions ("🐐🇵🇹⚽ — which player is this?" vs
  // "🇦🇷🐐🏆 — which player is this?") differ only in their emoji,
  // so stripping non-ASCII would falsely call them duplicates.
  return String(s).toLowerCase().replace(/[\p{P}\p{Z}]+/gu, " ").trim();
}
function slugify(title) {
  return title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80);
}
function longDate(iso) {
  return new Date(iso + "T00:00:00Z").toLocaleDateString("en-GB", {
    day: "numeric", month: "long", year: "numeric", timeZone: "UTC",
  });
}
function shortDate(iso) {
  return new Date(iso + "T00:00:00Z").toLocaleDateString("en-GB", {
    day: "numeric", month: "short", year: "numeric", timeZone: "UTC",
  });
}
function capFirst(s) { return s.charAt(0).toUpperCase() + s.slice(1); }

async function readJsonFile(p) {
  return JSON.parse(await fs.readFile(p, "utf8"));
}

async function loadExistingQuizzes() {
  const dir = path.join(ROOT, "content", "quizzes");
  let files = [];
  try { files = (await fs.readdir(dir)).filter((f) => f.endsWith(".json")).sort(); }
  catch { return []; }
  const out = [];
  for (const f of files) {
    try {
      const q = await readJsonFile(path.join(dir, f));
      out.push(q);
    } catch (e) {
      log(`warning: could not parse existing quiz ${f}, skipping for dedupe: ${e.message}`);
    }
  }
  return out;
}

function pickCandidates(existing) {
  const usedTopics = new Set(existing.map((q) => (q.topic || "").trim()));
  const usedTitles = new Set(existing.map((q) => normText(q.title || "")));
  const usedSlugs = new Set(existing.map((q) => String(q.id || q.slug || "").replace(/^\//, "").replace(/^quiz\//, "")));
  const fresh = TOPICS.filter((t) => {
    if (usedTopics.has(t.topic)) return false;
    if (usedTitles.has(normText(t.title))) return false;
    if (usedSlugs.has(slugify(t.title))) return false;
    return true;
  });
  if (fresh.length > 0) return fresh.slice(0, 2);
  // Queue exhausted: remake the oldest published quiz as a "Part 2"
  // with a new set of questions.
  const oldest = [...existing].sort((a, b) => String(a.createdAt || "").localeCompare(String(b.createdAt || "")))[0];
  if (!oldest) return [];
  return [{
    title: `${oldest.title.replace(/\s*\(Part 2\)\s*$/i, "")} (Part 2)`,
    category: oldest.category || "Football",
    topic: oldest.topic || "Football",
    difficulty: oldest.difficulty || "medium",
    angle: "A brand-new set of 10 questions on the same theme as the original quiz. Do NOT repeat any question from the original.",
    part2Of: oldest.id,
  }];
}

function buildPrompt(topic, existing, previousErrors) {
  const existingTitles = existing.map((q) => `- ${q.title} (/quiz/${q.id}/)`).join("\n") || "- (none yet besides the first quiz)";
  const existingQuestions = existing
    .filter((q) => (q.topic || "") === topic.topic)
    .flatMap((q) => (q.questions || []).map((x) => x.text));
  return [
    `You write one football/entertainment quiz for KickTrivia, a free quiz site for football fans around the world. Our main readers are in the US and UK, but the copy must read as global \u2014 never address readers as US or UK fans, and never limit a quiz to one country. Output ONLY valid JSON, no markdown, no explanation.`,
    ``,
    `Planned quiz (follow it, but fix the title if it embeds a question count other than 10 — every quiz has exactly 10 questions):`,
    `- Title: ${topic.title}`,
    `- Category: ${topic.category}`,
    `- Topic: ${topic.topic}`,
    `- Difficulty: ${topic.difficulty}`,
    `- Angle: ${topic.angle}`,
    ``,
    `FACT RULES — break these and the quiz is rejected:`,
    `- Use ONLY facts that are established and verifiable (real scores, records, dates, winners). Never invent a statistic, record, date, quote, or transfer story.`,
    `- If a question touches a transfer, the fact MUST say whether it is a rumor, a negotiation, or official, and name the source (for example "reported by BBC Sport").`,
    `- Do not repeat any of these already-published quiz titles:`,
    existingTitles,
    existingQuestions.length
      ? `- Do not repeat any of these questions already used on this topic:\n${existingQuestions.map((t) => `  * ${t}`).join("\n")}`
      : `- This topic has no published questions yet.`,
    ``,
    `JSON SCHEMA (exact keys, no extras at top level):`,
    `{`,
    `  "title": "string, <= 120 chars, the quiz title (adjust any embedded count to 10)",`,
    `  "slug": "kebab-case, lowercase letters/numbers/hyphens only, e.g. ${slugify(topic.title)}",`,
    `  "category": "${topic.category}",`,
    `  "topic": "${topic.topic}",`,
    `  "difficulty": "${topic.difficulty}",`,
    `  "description": "1-2 sentences, <= 160 chars, for the meta description",`,
    `  "blurb": "1-2 sentences for the quiz card on the archive page",`,
    `  "intro": ["paragraph 1 (2-3 sentences, professional tone, written for football fans around the world)", "paragraph 2 (2-3 sentences)", "paragraph 3 (2-3 sentences, what the quiz covers and how scoring works)"],`,
    `  "questions": [ exactly 10 items, each: {"text": "question", "options": ["4 distinct plausible options"], "correctIndex": 0-3, "fact": "one-line fact that proves the answer"} ]`,
    `}`,
    `Rules: exactly 10 questions; exactly 4 options per question, all distinct; exactly one correct answer; the correct answer must not always sit in the same position — vary correctIndex across questions; facts must be short and prove the answer. Tone: professional and confident, written for a worldwide audience. Never mention the US, UK, or any single country as the audience.`,
    previousErrors ? `\nYour previous output was REJECTED for these reasons — fix all of them:\n${previousErrors.map((e) => `- ${e}`).join("\n")}` : ``,
  ].join("\n");
}

async function callGemini(prompt) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) fail("GEMINI_API_KEY is not set. In GitHub Actions it comes from the repo secret; locally, set QUIZ_FIXTURE=<path> to test with a sample file.");
  const res = await fetch(GEMINI_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": key },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: { temperature: 0.7, responseMimeType: "application/json" },
    }),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    fail(`Gemini API error: HTTP ${res.status} ${res.statusText}. ${body.slice(0, 300)}`);
  }
  const data = await res.json();
  const text = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("") || "";
  if (!text.trim()) fail("Gemini returned an empty response.");
  return text;
}

function parseQuizJson(text) {
  let cleaned = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  return JSON.parse(cleaned);
}

function validate(raw, existing) {
  const errors = [];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { errors: ["top level is not a JSON object"] };
  const need = ["title", "slug", "category", "topic", "difficulty", "description", "blurb", "intro", "questions"];
  for (const k of need) if (!(k in raw)) errors.push(`missing field: ${k}`);
  if (errors.length) return { errors };
  if (typeof raw.title !== "string" || !raw.title.trim() || raw.title.length > 120) errors.push("title must be a non-empty string <= 120 chars");
  if (typeof raw.slug !== "string" || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(raw.slug)) errors.push("slug must be kebab-case (lowercase letters, numbers, hyphens)");
  if (!["Football", "Entertainment"].includes(raw.category)) errors.push('category must be "Football" or "Entertainment"');
  if (!["easy", "medium", "hard"].includes(raw.difficulty)) errors.push('difficulty must be "easy", "medium" or "hard"');
  if (typeof raw.description !== "string" || !raw.description.trim() || raw.description.length > 160) errors.push("description must be a non-empty string <= 160 chars");
  if (typeof raw.blurb !== "string" || !raw.blurb.trim()) errors.push("blurb must be a non-empty string");
  if (!Array.isArray(raw.intro) || raw.intro.length < 2 || raw.intro.length > 4 || raw.intro.some((p) => typeof p !== "string" || !p.trim())) errors.push("intro must be an array of 2-4 non-empty paragraphs");
  if (!Array.isArray(raw.questions) || raw.questions.length !== QUESTIONS_PER_QUIZ) {
    errors.push(`questions must be an array of exactly ${QUESTIONS_PER_QUIZ}`);
  } else {
    const seen = new Set();
    raw.questions.forEach((q, i) => {
      const n = i + 1;
      if (!q || typeof q !== "object") { errors.push(`question ${n}: not an object`); return; }
      if (typeof q.text !== "string" || !q.text.trim()) errors.push(`question ${n}: empty text`);
      if (!Array.isArray(q.options) || q.options.length !== 4 || q.options.some((o) => typeof o !== "string" || !o.trim())) errors.push(`question ${n}: must have exactly 4 non-empty options`);
      else if (new Set(q.options.map((o) => normText(o))).size !== 4) errors.push(`question ${n}: options must be 4 distinct answers`);
      if (!Number.isInteger(q.correctIndex) || q.correctIndex < 0 || q.correctIndex > 3) errors.push(`question ${n}: correctIndex must be 0-3`);
      if (typeof q.fact !== "string" || !q.fact.trim()) errors.push(`question ${n}: empty fact`);
      const norm = normText(q.text || "");
      if (norm) {
        if (seen.has(norm)) errors.push(`question ${n}: duplicate of another question in this quiz`);
        seen.add(norm);
      }
    });
  }
  // Dedupe against published quizzes + slug uniqueness.
  const existingSlugs = new Set(existing.map((q) => String(q.id || "").replace(/^\//, "").replace(/^quiz\//, "")));
  if (existingSlugs.has(raw.slug)) errors.push(`slug "${raw.slug}" is already used by a published quiz`);
  const existingQ = new Set(existing.flatMap((q) => (q.questions || []).map((x) => normText(x.text || ""))));
  (raw.questions || []).forEach((q, i) => {
    if (q && typeof q.text === "string" && existingQ.has(normText(q.text))) {
      errors.push(`question ${i + 1}: already asked in a published quiz`);
    }
  });
  if (errors.length) return { errors };
  return { quiz: raw };
}

function blurbFor(q) {
  return (q.blurb || q.description || `${q.topic || "Football"} quiz — 10 questions, 20 seconds each.`);
}

function cardHtml(q) {
  const date = shortDate(q.createdAt || today);
  return [
    `<article class="card">`,
    `            <span class="tag tag-live">Live now</span>`,
    `            <h3><a href="/quiz/${escHtml(q.id)}/">${escHtml(q.title)}</a></h3>`,
    `            <p class="meta"><span>10 questions</span><span>${escHtml(capFirst(q.difficulty || "medium"))}</span><span>Published ${escHtml(date)}</span></p>`,
    `            <p>${escHtml(blurbFor(q))}</p>`,
    `            <a class="btn" href="/quiz/${escHtml(q.id)}/">Play Now</a>`,
    `          </article>`,
  ].join("\n");
}

function renderQuizPage(quiz, others, queueNext) {
  const levels = levelsFor(quiz.category);
  const pageJson = {
    category: quiz.category,
    difficulty: quiz.difficulty,
    id: quiz.id,
    language: "en",
    levels,
    questions: quiz.questions,
    secondsPerQuestion: SECONDS_PER_QUESTION,
    title: quiz.title,
  };
  const embedded = JSON.stringify(pageJson).replace(/</g, "\\u003c");
  const shortTitle = quiz.title.includes("?") ? quiz.title.slice(0, quiz.title.indexOf("?") + 1) : quiz.title;
  const introHtml = quiz.intro.map((p) => `        <p>${escHtml(p)}</p>`).join("\n");
  const closing = `        <p>This is the latest quiz on KickTrivia, and new quizzes arrive every day. Play this one now, share your score, and come back tomorrow for the next.</p>`;
  const levelRows = levels.map((l) => `            <tr><td>${l.min}–${l.max}</td><td>${escHtml(l.label)}</td><td>${escHtml(l.message)}</td></tr>`).join("\n");
  const faqJson = [
    { q: "How many questions are in this quiz?", a: "Ten questions, each with four answer options and a 20-second timer." },
    { q: "What are the fan levels?", a: levels.map((l) => `${l.min}–${l.max} is ${l.label}`).join(", ").replace(/, ([^,]*)$/, ", and $1") + "." },
    { q: "Can I see the answers after I finish?", a: "Yes — the full answer key with a one-line fact for every question appears on the results screen." },
  ];
  const faqLd = JSON.stringify({
    "@context": "https://schema.org", "@type": "FAQPage",
    mainEntity: faqJson.map((f) => ({ "@type": "Question", name: f.q, acceptedAnswer: { "@type": "Answer", text: f.a } })),
  }, null, 2).replace(/</g, "\\u003c");
  const faqHtml = faqJson.map((f) => `          <details>\n            <summary>${escHtml(f.q)}</summary>\n            <p>${escHtml(f.a)}</p>\n          </details>`).join("\n");

  let nextCards = "";
  const liveOthers = others.slice(0, 3);
  nextCards = liveOthers.map((o) => cardHtml(o)).join("\n");
  if (liveOthers.length < 3) {
    const fill = queueNext.slice(0, 3 - liveOthers.length).map((t) => [
      `          <article class="card">`,
      `            <span class="tag tag-soon">Coming soon</span>`,
      `            <h3>${escHtml(t.title)}</h3>`,
      `            <p>${escHtml(t.angle)}</p>`,
      `          </article>`,
    ].join("\n"));
    nextCards = [nextCards, ...fill].filter(Boolean).join("\n");
  }

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escHtml(quiz.title)} | KickTrivia</title>
  <meta name="description" content="${escHtml(quiz.description)}">
  <link rel="canonical" href="${SITE_URL}/quiz/${quiz.id}/">
  <meta property="og:type" content="article">
  <meta property="og:title" content="${escHtml(quiz.title)}">
  <meta property="og:description" content="${escHtml(quiz.description)}">
  <meta property="og:url" content="${SITE_URL}/quiz/${quiz.id}/">
  <meta property="og:site_name" content="KickTrivia">
  <meta property="og:image" content="${SITE_URL}/assets/img/hero-illustration.jpg">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="${escHtml(quiz.title)}">
  <meta name="twitter:description" content="${escHtml(quiz.description)}">
  <meta name="twitter:image" content="${SITE_URL}/assets/img/hero-illustration.jpg">
  <link rel="stylesheet" href="/assets/css/style.css">
  <script type="application/ld+json">
  {
    "@context": "https://schema.org",
    "@type": "Article",
    "headline": ${JSON.stringify(quiz.title)},
    "description": ${JSON.stringify(quiz.description)},
    "image": "${SITE_URL}/assets/img/hero-illustration.jpg",
    "author": {"@type": "Organization", "name": "KickTrivia", "url": "${SITE_URL}/"},
    "publisher": {"@type": "Organization", "name": "KickTrivia", "url": "${SITE_URL}/", "logo": {"@type": "ImageObject", "url": "${SITE_URL}/assets/img/logo.svg"}},
    "datePublished": "${quiz.createdAt}",
    "dateModified": "${quiz.createdAt}",
    "mainEntityOfPage": "${SITE_URL}/quiz/${quiz.id}/",
    "inLanguage": "en"
  }
  </script>
  <script type="application/ld+json">
  {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    "itemListElement": [
      {"@type": "ListItem", "position": 1, "name": "Home", "item": "${SITE_URL}/"},
      {"@type": "ListItem", "position": 2, "name": "All Quizzes", "item": "${SITE_URL}/quizzes/"},
      {"@type": "ListItem", "position": 3, "name": ${JSON.stringify(shortTitle)}, "item": "${SITE_URL}/quiz/${quiz.id}/"}
    ]
  }
  </script>
  <script type="application/ld+json">
${faqLd}
  </script>
  <script data-cfasync="false" src="https://abscloud.org/1/84697fb47d688fc4d508c693cc390fab"></script>
  <script data-cfasync="false" src="https://bauval.org/14/6306a6f3b1b65b753e2be51b3e7a0a0e"></script>
</head>
<body>
  <header class="site-header">
    <div class="wrap">
      <a class="logo" href="/" aria-label="KickTrivia home">
        <svg class="ball" viewBox="0 0 32 32" aria-hidden="true"><circle cx="16" cy="16" r="15" fill="#f2f7f3"/><polygon points="16,11 21,14.5 19,20.5 13,20.5 11,14.5" fill="#0b1f14"/><path d="M16 11V4M21 14.5l6-2M19 20.5l4 5M13 20.5l-4 5M11 14.5l-6-2" stroke="#0b1f14" stroke-width="1.6" fill="none"/></svg>
        Kick<em>Trivia</em>
      </a>
      <nav class="main-nav" aria-label="Main">
        <a href="/">Home</a>
        <a href="/quizzes/">All Quizzes</a>
        <a href="/standings/">Standings</a>
        <a href="/matchday/">Matchday</a>
        <a href="/predictor/">Predictor</a>
        <a href="/transfers/">Transfers</a>
        <a href="/about/">About</a>
        <a href="/contact/">Contact</a>
      </nav>
    </div>
  </header>

  <main>
    <div class="wrap">
      <article class="article">
        <p class="breadcrumb"><a href="/">Home</a> &rsaquo; <a href="/quizzes/">All Quizzes</a> &rsaquo; ${escHtml(shortTitle)}</p>
        <h1>${escHtml(quiz.title)}</h1>
        <p class="meta"><span>10 questions</span><span>${escHtml(capFirst(quiz.difficulty))}</span><span>${escHtml(quiz.category)} quiz</span><span>Published ${escHtml(longDate(quiz.createdAt))}</span></p>

${introHtml}
${closing}

        <script async fetchpriority="high" data-cfasync="false" src="https://bauval.org/21/9962f7ee7ea0d0688836bc8822f0969a"></script>
        <div id="container-9962f7ee7ea0d0688836bc8822f0969a"></div>

        <div class="quiz-box" id="quiz-box">
          <div class="quiz-start">
            <p><strong>10 questions &middot; 20 seconds each</strong></p>
            <p>Loading the quiz&hellip; (If this message stays, JavaScript is off — the quiz needs JavaScript to run the timer and score.)</p>
          </div>
        </div>
        <p id="quiz-plays"></p>
        <div class="toast" id="toast" role="status" aria-live="polite"></div>

        <h2>Your fan level</h2>
        <table class="score-table">
          <thead><tr><th>Score</th><th>Level</th><th>What it means</th></tr></thead>
          <tbody>
${levelRows}
          </tbody>
        </table>

        <script>
  atOptions = {
    'key' : 'c81ceb17564703e5eb6806dfb637be50',
    'format' : 'iframe',
    'height' : 250,
    'width' : 300,
    'params' : {}
  };
</script>
<script data-cfasync="false" src="https://bauval.org/22/c81ceb17564703e5eb6806dfb637be50"></script>
        <script async fetchpriority="high" data-cfasync="false" src="https://bauval.org/21/9962f7ee7ea0d0688836bc8822f0969a"></script>
        <div id="container-9962f7ee7ea0d0688836bc8822f0969a"></div>

        <h2>Try next quiz</h2>
        <p>More quizzes are coming every day. These are next on the calendar:</p>
        <div class="grid">
${nextCards}
        </div>
        <p><a href="/quizzes/">See all quizzes &rsaquo;</a></p>

        <h2>Frequently asked questions</h2>
        <div class="faq">
${faqHtml}
        </div>

        <div class="fact-box">
          <p><strong>Fact check note:</strong> every answer in this quiz is based on established records and widely reported facts. If a question touches a transfer, the fact line states whether the news is a rumor, a negotiation, or official, and names the source. If you spot an error, please let us know via the contact page.</p>
        </div>
      </article>
    </div>
  </main>

  <footer class="site-footer">
    <div class="wrap">
      <nav aria-label="Footer">
        <a href="/about/">About</a>
        <a href="/privacy/">Privacy Policy</a>
        <a href="/contact/">Contact</a>
        <a href="/quizzes/">All Quizzes</a>
        <a href="/standings/">Standings</a>
        <a href="/matchday/">Matchday</a>
        <a href="/predictor/">Predictor</a>
        <a href="/transfers/">Transfers</a>
      </nav>
      <p>© 2026 KickTrivia. All rights reserved.</p>
      <p class="disclaimer">KickTrivia is an independent quiz site. It is not affiliated with, endorsed by, or connected to FIFA, UEFA, the Premier League, or any club or broadcaster. Team and competition names are used only to identify the subject of a quiz question.</p>
    </div>
  </footer>

  <script type="application/json" id="quiz-data">
  ${embedded}
  </script>
  <script src="/assets/js/quiz.js"></script>
</body>
</html>
`;
}

// Remove the "Coming soon" card for this quiz, if the page already
// teased it (same title). Only the first matching card is removed.
function removeComingSoonCard(html, quiz, where) {
  const blocks = [...html.matchAll(/<article class="card">[\s\S]*?<\/article>/g)];
  for (const b of blocks) {
    const block = b[0];
    if (!block.includes("tag-soon")) continue;
    const h3 = block.match(/<h3>([\s\S]*?)<\/h3>/);
    if (!h3) continue;
    const cardTitle = normText(h3[1].replace(/<[^>]+>/g, ""));
    if (cardTitle && (cardTitle === normText(quiz.title) || cardTitle.includes(normText(quiz.title)) || normText(quiz.title).includes(cardTitle))) {
      log(`removed the matching "Coming soon" card for "${quiz.title}" from ${where}.`);
      return html.replace(block, "");
    }
  }
  return html;
}

function prependCard(html, quiz, where) {
  const gridMarker = '<div class="grid">';
  const at = html.indexOf(gridMarker);
  if (at === -1) fail(`${where}: could not find the quiz grid to insert the new card.`);
  return html.slice(0, at + gridMarker.length) + "\n          " + cardHtml(quiz) + html.slice(at + gridMarker.length);
}

async function updateArchive(quiz) {
  const p = path.join(ROOT, "quizzes", "index.html");
  let html = await fs.readFile(p, "utf8");
  html = prependCard(html, quiz, "quizzes/index.html");
  html = removeComingSoonCard(html, quiz, "the archive");
  await fs.writeFile(p, html, "utf8");
}

const NUMBER_WORDS = ["Zero", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten",
  "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen", "Twenty"];

async function updateHomepage(quiz) {
  const p = path.join(ROOT, "index.html");
  let html = await fs.readFile(p, "utf8");
  if (html.includes(`/quiz/${quiz.id}/`)) {
    log("homepage already links this quiz; skipping homepage card.");
    return;
  }
  html = prependCard(html, quiz, "index.html");
  html = removeComingSoonCard(html, quiz, "the homepage");
  // Keep the "N quizzes are live now" line honest: recount live cards.
  const liveCount = (html.match(/tag-live/g) || []).length;
  const word = NUMBER_WORDS[liveCount] || String(liveCount);
  html = html.replace(
    /(<p class="section-sub">)[A-Za-z0-9]+ quizzes are live now\./,
    `$1${word} quizzes are live now.`
  );
  await fs.writeFile(p, html, "utf8");
}

async function updateSitemap(quiz) {
  const p = path.join(ROOT, "sitemap.xml");
  let xml = await fs.readFile(p, "utf8");
  // Block-based so it works whether entries are single-line or
  // multi-line. Updates lastmod of the home + archive entries and
  // inserts the new quiz URL right after the archive entry.
  let inserted = false;
  xml = xml.replace(/<url>[\s\S]*?<\/url>/g, (block) => {
    const loc = (block.match(/<loc>([^<]*)<\/loc>/) || [])[1] || "";
    const isHome = loc === SITE_URL + "/";
    const isArchive = /\/quizzes\/$/.test(loc);
    let out = block;
    if (isHome || isArchive) {
      out = out.replace(/<lastmod>[^<]*<\/lastmod>/, `<lastmod>${today}</lastmod>`);
      if (isArchive && !inserted) {
        inserted = true;
        out += `\n  <url><loc>${SITE_URL}/quiz/${quiz.id}/</loc><lastmod>${today}</lastmod><changefreq>monthly</changefreq><priority>0.9</priority></url>`;
      }
    }
    return out;
  });
  if (!inserted) fail("sitemap.xml: could not find the /quizzes/ entry to insert the new quiz URL after.");
  await fs.writeFile(p, xml, "utf8");
}

async function main() {
  log(`site root: ${ROOT} (today: ${today})`);
  const existing = await loadExistingQuizzes();
  log(`found ${existing.length} published quiz(zes).`);
  const candidates = pickCandidates(existing);
  if (candidates.length === 0) fail("No topic left to generate: the queue is empty and no quiz exists to remake.");
  log(`next topics: ${candidates.map((c) => c.title).join(" | ")}`);

  let generated = null;
  let lastErrors = [];
  for (const topic of candidates) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      log(`generating "${topic.title}" (attempt ${attempt})...`);
      let rawText;
      if (process.env.QUIZ_FIXTURE) {
        rawText = await fs.readFile(process.env.QUIZ_FIXTURE, "utf8");
        log(`using local fixture ${process.env.QUIZ_FIXTURE} instead of Gemini.`);
      } else {
        rawText = await callGemini(buildPrompt(topic, existing, attempt > 1 ? lastErrors : null));
      }
      let raw;
      try { raw = parseQuizJson(rawText); }
      catch (e) { lastErrors = [`Gemini output was not valid JSON: ${e.message}`]; continue; }
      const { quiz, errors } = validate(raw, existing);
      if (quiz) { generated = quiz; break; }
      lastErrors = errors;
      log(`validation failed: ${errors.join("; ")}`);
    }
    if (generated) break;
    log(`giving up on "${topic.title}", trying the next topic.`);
  }
  if (!generated) fail(`Could not generate a valid quiz. Last errors: ${lastErrors.join("; ")}`);

  // Normalize: the file uses the full schema (extra metadata fields are
  // kept for future regeneration; the page embeds only the subset the
  // quiz engine needs, exactly like quiz #1).
  const quiz = {
    category: generated.category,
    createdAt: today,
    difficulty: generated.difficulty,
    id: generated.slug,
    language: "en",
    levels: levelsFor(generated.category),
    questions: generated.questions,
    questionsPerQuiz: QUESTIONS_PER_QUIZ,
    secondsPerQuestion: SECONDS_PER_QUESTION,
    slug: `/quiz/${generated.slug}`,
    source: `Gemini ${MODEL}, generated ${today}. Facts limited to established records; transfer items (if any) carry rumor/negotiation/official status + source in the fact line.`,
    title: generated.title,
    topic: generated.topic,
    description: generated.description,
    blurb: generated.blurb,
    intro: generated.intro,
  };

  const quizDir = path.join(ROOT, "quiz", quiz.id);
  await fs.mkdir(quizDir, { recursive: true });
  await fs.writeFile(path.join(ROOT, "content", "quizzes", `${quiz.id}.json`), JSON.stringify(quiz) + "\n", "utf8");
  log(`wrote content/quizzes/${quiz.id}.json`);

  const others = [...existing].sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
  const queueNext = TOPICS.filter((t) => t.topic !== quiz.topic && !existing.some((q) => (q.topic || "") === t.topic)).slice(0, 3);
  await fs.writeFile(path.join(quizDir, "index.html"), renderQuizPage(quiz, others, queueNext), "utf8");
  log(`wrote quiz/${quiz.id}/index.html`);

  await updateArchive(quiz);
  log("updated quizzes/index.html");
  await updateHomepage(quiz);
  log("updated index.html (homepage grid)");
  await updateSitemap(quiz);
  log("updated sitemap.xml");

  if (process.env.GITHUB_ENV) {
    await fs.appendFile(process.env.GITHUB_ENV, `QUIZ_SLUG=${quiz.id}\nQUIZ_TITLE=${quiz.title.replace(/\n/g, " ")}\n`);
  }
  log(`DONE — new quiz: "${quiz.title}"`);
  log(`URL: ${SITE_URL}/quiz/${quiz.id}/`);
}

main().catch((e) => fail(e && e.stack ? e.stack : String(e)));
