# KickTrivia

Free football quizzes, transfer news with a quiz, and legal big-match schedules — in English, for US/UK/Canada/Europe (Tier 1) readers.

- **Live site:** https://kicktrivia-teal.vercel.app/ (Vercel Hobby, free) — **live since 10 December 2026**
- **Repo:** https://github.com/neulogoz/kicktrivia (transferred from `uchihasig/kicktrivia` on 11 December 2026; old links redirect)
- **Monetization:** Adsterra only (Popunder + Social Bar + Native Banner + Banner 300x250). Native Banner and Banner 300x250 are live on the site; Popunder + Social Bar codes exist in Adsterra but are not yet installed on the site (pending push).
- **Status:** Live. 4 quizzes published (10 Dec 2026), daily quiz + daily transfer/matchday automation running, Google Search Console + Bing Webmaster Tools verified 10 Dec 2026 (sitemap accepted, 10 URLs).

## Content pillars (30-day plan)

| Pillar | Share | What it is |
|---|---|---|
| Evergreen quizzes | 50% | Premier League, World Cup, Champions League, guess the player — 10 questions each |
| Transfers + quiz | 30% | Curated transfer news from trusted sources (rumor / negotiation / official + source) + 5-question quiz |
| Matchday (legal) | 20% | Fixtures, kick-off times, official broadcast links, prediction poll, post-match quiz |

## Tech

Plain static HTML/CSS/JS — no framework, no build step, no external fonts or CDNs. That keeps pages fast (target: under 3 seconds) and deployable on Vercel as-is.

```
index.html                          Homepage
quizzes/index.html                  Quiz archive (newest first)
quiz/are-you-a-true-football-fan/   Quiz No. 1 (Article No. 1 from the 30-day pack)
about/  privacy/  contact/          Legal pages
assets/css/style.css                One shared stylesheet (mobile-first)
assets/js/quiz.js                   Shared quiz engine (20s timer, score, share)
content/quizzes/*.json              One JSON file per quiz (source of truth)
content/orders.json                 Quiz orders, modelled on AlphaPost Quiz Maker (max 3 active)
scripts/generate-quiz.mjs           Daily quiz generator (Gemini)
scripts/generate-content.mjs        Daily transfer + matchday generator (Gemini + football-data.org)
.github/workflows/daily-quiz.yml    Daily quiz, 12:00 UTC (19:00 WIB)
.github/workflows/daily-content.yml Daily transfers + matchday, 12:00 UTC (19:00 WIB)
robots.txt  sitemap.xml  404.html  vercel.json
```

## How to add a new quiz

1. Copy `content/quizzes/are-you-a-true-football-fan.json` to `content/quizzes/<new-slug>.json` and edit it:
   `id`, `slug`, `title`, `category`, `topic`, `difficulty`, and 10 `questions` — each with `text`, 4 `options`, `correctIndex`, and a one-line `fact`.
2. Copy the folder `quiz/are-you-a-true-football-fan/` to `quiz/<new-slug>/` and update: title, meta description, canonical, Open Graph, JSON-LD (Article + BreadcrumbList + FAQPage), the intro (150–250 words), and the embedded `<script type="application/json" id="quiz-data">` block (paste the same JSON as step 1).
3. Add the new quiz card to `index.html` and `quizzes/index.html`, and add its URL to `sitemap.xml` (update `lastmod`).
4. **Verify every fact before publishing.** Check answers against the record (official competition/club pages, trusted sources). Never invent a transfer, score or quote. If a record depends on a recent tournament whose results are disputed or unverified, time-anchor the question (e.g. "going into the 2026 World Cup…") instead of stating it as current fact — see the note on Question 5 of Quiz No. 1.
5. Commit and push — Vercel auto-deploys from `main`.

## Quiz UI rules (learned from the GoalMind teardown)

- Every answer gives instant feedback: correct/wrong, the right answer, and a one-line fact. Never a silent or dead button.
- 20 seconds per question (GoalMind's 10s was too tight for reading).
- Share buttons must work: Copy Link (clipboard + fallback + visible confirmation) and WhatsApp share (`wa.me` link with the score in the text).
- Never invent play counts or win rates. The only counter is a localStorage count labelled "Finished on this device".
- Quiz buttons must never be covered by ads or anything else — test at 390px width.
- Every quiz is one URL with a unique title/description, in the sitemap, with an archive entry. No single-page app that hides content from Google.

## Adsterra

1. In Adsterra: add the site, paste the verification code, click Verify. (Done — domain `kicktrivia-teal.vercel.app` added; 4 zones created: Popunder_1, SocialBar_1, NativeBanner_1, 300x250_1.)
2. Native Banner + Banner 300x250 are live on the site. Popunder + Social Bar are still placeholders in the code — install the real codes next (see TODO).
3. Replace the `<!-- ADSTERRA: ... -->` comment placeholders in the templates:
   - Popunder + Social Bar: global template (every page, once each).
   - Native Banner: inside the quiz article — after the intro, and after the result.
   - Banner 300x250: below the score table.
4. Adult ads OFF. Do not click your own ads, do not buy bot traffic, do not change Adsterra's code, do not run AdSense on a page with Popunder.
5. Test on a real phone at 390px: ads must not cover quiz buttons, the timer or navigation.

## Daily automation (live)

- **Daily Quiz** (`.github/workflows/daily-quiz.yml`): runs daily at 12:00 UTC (19:00 WIB — Tier 1 timing: US morning, UK midday, Australia night). Free Gemini key (Google AI Studio, account `uchihasigit@gmail.com`) is stored as GitHub Secret `GEMINI_API_KEY` — never in the repo, never in chat.
- **Daily Content** (`.github/workflows/daily-content.yml`): same schedule. Generates transfers (BBC/Sky/ESPN RSS, classified by Gemini, labelled rumor/negotiation/official + source) and matchday fixtures/results (football-data.org, key in GitHub Secret `FOOTBALL_DATA_API_KEY`), refreshes the Score Predictor.
- Both workflows validate, write JSON + pages, update the archive/sitemap, commit as "KickTrivia Bot" and push — Vercel deploys automatically.
- "Post one now" = run the workflow manually from the Actions tab (workflow_dispatch).
- NOTE: after the repo transfer to `neulogoz` on 11 Dec 2026, repo-level Actions secrets stay attached per GitHub docs, but this has not yet been proven by a post-transfer run. If a run after the transfer fails on a missing/invalid secret, re-create `GEMINI_API_KEY` and `FOOTBALL_DATA_API_KEY` in Settings → Secrets and variables → Actions. First post-transfer scheduled runs: 12:00 UTC, 11 Dec 2026.

## SEO (WordPress standard, on Vercel)

- Unique title (50–60 chars) + meta description (120–155 chars) per page, one H1, clean URLs, canonical, Open Graph, JSON-LD (WebSite, Article, FAQPage, BreadcrumbList).
- `robots.txt` + `sitemap.xml` from day one; add every new quiz URL to the sitemap.
- Google Search Console + Bing Webmaster Tools: **verified 10 Dec 2026**, sitemap submitted and accepted (10 URLs, Status Success, homepage indexed).
- See `../bola-adsterra/SEO-CHECKLIST.md` (in the workspace, not this repo) for the full checklist.

## Known issues

- The daily quiz generator updates the quiz page + archive + sitemap, but does **not** update the homepage "Latest quizzes" cards: as of 10 Dec 2026 the homepage still shows only quizzes No. 1–2 as "Live now" although No. 3–4 are live. Fix the generator (or update `index.html` manually) so new quizzes appear on the homepage.
- The score-level table on entertainment quizzes still uses football copy ("You really know your football") — the generator should use per-category copy.

## Still missing / TODO

- [ ] Install Adsterra Popunder + Social Bar codes (zones exist; push blocked earlier by GitHub 429 — retry, re-fetching the live head first)
- [ ] Verify Native Banner renders on every placed page (duplicate container ID on quiz pages — same unit twice may render once; may need a second distinct Native unit)
- [ ] Publish first 3 Pinterest Pins (images + copy ready; Pinterest email confirmed 11 Dec 2026, but login was flagged "account may be compromised" — password reset / Google sign-in needed)
- [ ] YouTube: channel @KickTrivia-i1w live with branding; Short #1 rendered (visuals + narration, music pending); Ronaldo long rendered 9 min 2 s (visuals only, narration + music pending)
- [ ] Facebook Page retry (creation blocked 10 Dec 2026: "too many attempts to create a Page recently" — retry after the limit clears)
- [ ] Google Analytics (GA4)
- [ ] Dedicated contact email (the Contact page says so honestly for now — do not invent one)
- [ ] Day 14 and Day 30 reviews from real data — no income promises; CPM figures in the pack are illustrations only

## Sources

- First quiz: Sample Article No. 1 from the user-supplied "Global Football & Entertainment Quizzes — 30-Day Pack" PDF (12 football + 8 entertainment titles, 30-day calendar).
- Plan: user-supplied "Monetisasi Adsterra Niche Bola" planner PDF (pillars 50/30/20, safety lines).
- Competitor lessons: `GOALMIND-TEARDOWN.md` (goal-mind-vert.vercel.app, checked 10 Dec 2026).
