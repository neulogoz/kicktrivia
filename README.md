# KickTrivia

Free football quizzes, transfer news with a quiz, and legal big-match schedules — in English, for US/UK/Canada/Europe (Tier 1) readers.

- **Live site (planned):** https://kicktrivia-teal.vercel.app/ (Vercel Hobby, free)
- **Repo:** https://github.com/uchihasig/kicktrivia
- **Monetization:** Adsterra only (Popunder + Social Bar + Native Banner + Banner 300x250) — installed only after the domain is approved. No real ad code is in this repo yet, only clearly-marked comment placeholders.
- **Status:** Scaffold + first quiz live locally, 10 December 2026. Not deployed yet.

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

## Adsterra (do this only after domain approval)

1. In Adsterra: add the site, paste the verification code, click Verify.
2. Create zones: Popunder, Social Bar, Native Banner, Banner 300x250.
3. Replace the `<!-- ADSTERRA: ... -->` comment placeholders in the templates:
   - Popunder + Social Bar: global template (every page, once each).
   - Native Banner: inside the quiz article — after the intro, and after the result.
   - Banner 300x250: below the score table.
4. Adult ads OFF. Do not click your own ads, do not buy bot traffic, do not change Adsterra's code, do not run AdSense on a page with Popunder.
5. Test on a real phone at 390px: ads must not cover quiz buttons, the timer or navigation.

## Daily quiz automation (not wired up yet)

`content/orders.json` holds up to 3 active orders (category, topics, language, difficulty, questions per quiz, quizzes per day), modelled on AlphaPost Quiz Maker. The generator is not built yet. When it is:

- A free Gemini key (Google AI Studio, account `uchihasigit@gmail.com`) is stored as a **GitHub Secret** — never in the repo, never in chat.
- A GitHub Actions workflow runs daily, generates one quiz per active order, validates it (4 options, 1 correct answer, no duplicate question in the last 30 days, no invented transfer facts), writes the JSON + page, and pushes — Vercel deploys automatically.
- "Post one now" = run the workflow manually once.

## SEO (WordPress standard, on Vercel)

- Unique title (50–60 chars) + meta description (120–155 chars) per page, one H1, clean URLs, canonical, Open Graph, JSON-LD (WebSite, Article, FAQPage, BreadcrumbList).
- `robots.txt` + `sitemap.xml` from day one; add every new quiz URL to the sitemap.
- Register the live site in Google Search Console and Bing Webmaster Tools and submit the sitemap.
- See `../bola-adsterra/SEO-CHECKLIST.md` (in the workspace, not this repo) for the full checklist.

## Still missing / TODO

- [ ] Push this scaffold to https://github.com/uchihasig/kicktrivia (repo was created manually; do not push from here without confirmation)
- [ ] Create the Vercel project from the repo; confirm `kicktrivia-teal.vercel.app` is available
- [ ] Adsterra: add + verify the domain, create the 4 zones, replace placeholders with real code
- [ ] Gemini key (GitHub Secret) + daily quiz GitHub Actions workflow
- [ ] Google Analytics (GA4) + Google Search Console + Bing Webmaster Tools
- [ ] Facebook Page, Pinterest, YouTube, Telegram accounts for KickTrivia (Pinterest + YouTube: `uchihasigit@gmail.com`)
- [ ] Dedicated contact email (the Contact page says so honestly for now — do not invent one)
- [ ] Quizzes No. 2–20 from the 30-day pack, one per day
- [ ] Day 14 and Day 30 reviews from real data — no income promises; CPM figures in the pack are illustrations only

## Sources

- First quiz: Sample Article No. 1 from the user-supplied "Global Football & Entertainment Quizzes — 30-Day Pack" PDF (12 football + 8 entertainment titles, 30-day calendar).
- Plan: user-supplied "Monetisasi Adsterra Niche Bola" planner PDF (pillars 50/30/20, safety lines).
- Competitor lessons: `GOALMIND-TEARDOWN.md` (goal-mind-vert.vercel.app, checked 10 Dec 2026).
