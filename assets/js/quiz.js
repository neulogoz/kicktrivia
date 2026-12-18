/* KickTrivia quiz engine — vanilla JS, no dependencies.
   Reads quiz data from <script type="application/json" id="quiz-data"> on the page.
   20 seconds per question. Immediate feedback on every answer (correct/wrong
   + the right answer + a one-line fact) — never a silent or dead button.
   Score is kept in memory only; "played on this device" is a localStorage
   counter, clearly labelled, and no play counts are invented.
   Optional mode: quiz-data "mode":"sudden-death" ends the quiz on the
   first wrong answer or timeout. Current correct-answer streak is
   shown in the progress line in every mode. */
(function () {
  "use strict";
  var dataEl = document.getElementById("quiz-data");
  var box = document.getElementById("quiz-box");
  if (!dataEl || !box) return;

  var QUIZ;
  try { QUIZ = JSON.parse(dataEl.textContent); } catch (e) { return; }
  var SECONDS = QUIZ.secondsPerQuestion || 20;
  /* Optional voluntary "Support us" Smartlink on the result screen.
     Empty string = button hidden. Score is never gated behind it. */
  var SUPPORT_URL = "";
  var SUDDEN_DEATH = QUIZ.mode === "sudden-death";
  var questions = QUIZ.questions || [];
  var index = 0, score = 0, streak = 0, timerId = null, timeLeft = SECONDS, answered = false;
  var results = []; // per-question true/false, for the Wordle-style share grid
  /* Score-continuation bridge: ?from=career4&score=2&done=9,10&boss=8
     (1-based question numbers). The two questions already revealed in the
     video count as answered, the unanswered final boss is played first,
     then the rest in normal order. Invalid/mismatched params are ignored
     and the quiz behaves exactly as before. */
  var CONT = (function () {
    try {
      var qs = new URLSearchParams(window.location.search);
      if (!qs.get("from")) return null;
      var done = (qs.get("done") || "").split(",").map(function (n) { return parseInt(n, 10) - 1; })
        .filter(function (n, i, a) { return n >= 0 && n < questions.length && a.indexOf(n) === i; });
      var boss = parseInt(qs.get("boss"), 10) - 1;
      var claimed = parseInt(qs.get("score"), 10);
      if (!done.length || boss < 0 || boss >= questions.length || done.indexOf(boss) !== -1) return null;
      if (claimed !== done.length) return null; // never grant a score the link cannot account for
      var order = [boss].concat(questions.map(function (_, i) { return i; })
        .filter(function (i) { return i !== boss && done.indexOf(i) === -1; }));
      return { done: done, boss: boss, order: order, used: false };
    } catch (e) { return null; }
  })();
  var playOrder = questions.map(function (_, i) { return i; });
  var doneCount = 0;

  function el(id) { return document.getElementById(id); }
  function toast(msg) {
    var t = el("toast");
    if (!t) return;
    t.textContent = msg;
    t.classList.add("show");
    setTimeout(function () { t.classList.remove("show"); }, 2600);
  }

  function renderStart() {
    var contHtml = CONT
      ? "<p><strong>You're already " + CONT.done.length + "/" + questions.length + " from the video.</strong> The final boss is your next question — finish all " + questions.length + " to lock in your score.</p>"
      : "";
    box.innerHTML =
      '<div class="quiz-start">' +
      "<p><strong>" + questions.length + " questions &middot; " + SECONDS + " seconds each</strong></p>" +
      contHtml +
      (SUDDEN_DEATH
        ? "<p><strong>Sudden Death:</strong> one wrong answer — or one timeout — and the quiz ends. How many can you survive?</p>"
        : "<p>Answer fast — the timer moves on when it hits zero. Your score and fan level appear at the end, with the full answer key.</p>") +
      '<button class="btn" id="quiz-start-btn" type="button">' + (CONT ? "Continue — Final Boss First" : "Start Quiz") + '</button>' +
      "</div>";
    el("quiz-start-btn").addEventListener("click", startQuiz);
  }

  function startQuiz() {
    index = 0; results = [];
    if (CONT && !CONT.used) {
      CONT.used = true;
      playOrder = CONT.order.slice();
      doneCount = CONT.done.length;
      score = doneCount; streak = doneCount;
      CONT.done.forEach(function (i) { results[i] = true; });
    } else {
      // Play Again always restarts the full quiz from zero.
      playOrder = questions.map(function (_, i) { return i; });
      doneCount = 0; score = 0; streak = 0;
    }
    renderQuestion();
  }
  function currentQ() { return questions[playOrder[index]]; }

  function renderQuestion() {
    answered = false;
    timeLeft = SECONDS;
    var q = currentQ();
    var shown = doneCount + index + 1;
    var pct = Math.round(((doneCount + index) / questions.length) * 100);
    var imgHtml = q.image
      ? '<p class="question-image"><img src="' + escapeHtml(q.image) + '" alt="' +
        escapeHtml(q.imageAlt || "Player silhouette") +
        '" style="max-width:100%;max-height:320px;width:auto;height:auto;border-radius:12px;display:block;margin:0 auto" loading="lazy"></p>'
      : "";
    var html =
      '<div class="quiz-progress"><span>Question ' + shown + " of " + questions.length + (doneCount && index === 0 ? ' &middot; Final Boss' : '') + '</span><span class="streak">Streak &times;' + streak + '</span><span class="timer" id="quiz-timer">' + timeLeft + 's</span></div>' +
      '<div class="progress-bar"><span style="width:' + pct + '%"></span></div>' +
      imgHtml +
      '<p class="question">' + escapeHtml(q.text) + "</p>" +
      '<ul class="options">' +
      q.options.map(function (opt, i) {
        return '<li><button type="button" data-i="' + i + '">' + escapeHtml(opt) + "</button></li>";
      }).join("") +
      "</ul>" +
      '<div class="feedback" id="quiz-feedback" hidden></div>';
    box.innerHTML = html;
    var btns = box.querySelectorAll(".options button");
    btns.forEach(function (b) {
      b.addEventListener("click", function () { answer(parseInt(b.getAttribute("data-i"), 10)); });
    });
    timerId = setInterval(tick, 1000);
  }

  function tick() {
    timeLeft -= 1;
    var t = el("quiz-timer");
    if (t) {
      t.textContent = timeLeft + "s";
      if (timeLeft <= 5) t.classList.add("low");
    }
    if (timeLeft <= 0) {
      clearInterval(timerId);
      answer(-1); // timeout counts as a wrong answer, with feedback shown
    }
  }

  function answer(choice) {
    if (answered) return;
    answered = true;
    clearInterval(timerId);
    var q = currentQ();
    var correct = choice === q.correctIndex;
    results[playOrder[index]] = correct;
    if (correct) { score += 1; streak += 1; } else { streak = 0; }
    var suddenEnd = SUDDEN_DEATH && !correct;

    var btns = box.querySelectorAll(".options button");
    btns.forEach(function (b, i) {
      b.disabled = true;
      if (i === q.correctIndex) b.classList.add("correct");
      else if (i === choice) b.classList.add("wrong");
      else b.classList.add("dim");
    });

    var fb = el("quiz-feedback");
    var verdict = correct
      ? "Correct! +1 point."
      : (choice === -1 ? "Time up! No point this time." : "Not quite — no point this time.");
    fb.innerHTML =
      "<p><strong>" + verdict + "</strong></p>" +
      (suddenEnd ? "<p><strong>Sudden Death — quiz over.</strong> You survived " + score + (score === 1 ? " question." : " questions.") + "</p>" : "") +
      '<p class="fact">' + escapeHtml(q.fact) + "</p>" +
      '<button class="btn" id="quiz-next-btn" type="button">' +
      (!suddenEnd && index + 1 < playOrder.length ? "Next Question" : "See My Result") +
      "</button>";
    fb.hidden = false;
    el("quiz-next-btn").addEventListener("click", function () {
      if (suddenEnd) { renderResult(true); return; }
      index += 1;
      if (index < playOrder.length) renderQuestion();
      else renderResult(false);
    });
  }

  function levelFor(s) {
    var levels = QUIZ.levels || [];
    for (var i = 0; i < levels.length; i++) {
      if (s >= levels[i].min && s <= levels[i].max) return levels[i];
    }
    return levels[levels.length - 1] || { label: "Fan", message: "" };
  }

  function shareGrid() {
    // Green = correct, red = wrong/timeout, white = never reached (Sudden Death).
    return questions.map(function (_, i) {
      return results[i] === true ? "\u{1F7E9}" : (results[i] === false ? "\u{1F7E5}" : "\u2B1C");
    }).join("");
  }

  function renderResult(suddenEnd) {
    var level = levelFor(score);
    var grid = shareGrid();
    var shareText = suddenEnd
      ? "Sudden Death: I survived " + score + (score === 1 ? " question" : " questions") + " (" + level.label + ") on the KickTrivia quiz \"" + QUIZ.title + "\" — can you beat me?"
      : "I scored " + score + "/" + questions.length + " (" + level.label + ") on the KickTrivia quiz \"" + QUIZ.title + "\" — can you beat me?";
    shareText += "\n" + grid;
    var pageUrl = window.location.href.split("#")[0].split("?")[0];
    var waUrl = "https://wa.me/?text=" + encodeURIComponent(shareText + "\n" + pageUrl);

    var keyRows = questions.map(function (q, i) {
      return "<tr><td>" + (i + 1) + "</td><td>" + escapeHtml(q.text) + "</td><td>" +
        escapeHtml(q.options[q.correctIndex]) + "</td><td>" + escapeHtml(q.fact) + "</td></tr>";
    }).join("");

    box.innerHTML =
      '<div class="result">' +
      (suddenEnd
        ? "<p>Sudden Death — you survived " + score + (score === 1 ? " question" : " questions") + "</p>"
        : "<p>Your score</p>") +
      '<p class="score-big">' + score + " / " + questions.length + "</p>" +
      '<p class="level">' + escapeHtml(level.label) + "</p>" +
      '<p class="share-grid" aria-label="Your result grid">' + grid + "</p>" +
      '<p id="quiz-day-streak"></p>' +
      "<p>" + escapeHtml(level.message) + "</p>" +
      '<div class="share-row">' +
      '<button class="btn" id="quiz-copy-btn" type="button">Copy Link</button>' +
      '<a class="btn btn-secondary" id="quiz-wa-btn" href="' + waUrl + '" target="_blank" rel="noopener">Share on WhatsApp</a>' +
      '<button class="btn btn-secondary" id="quiz-retry-btn" type="button">Play Again</button>' +
      '<button class="btn btn-secondary" id="quiz-card-btn" type="button">Share Score Card</button>' +
      '<button class="btn btn-secondary" id="quiz-card-dl-btn" type="button">Download Card</button>' +
      (SUPPORT_URL ? '<a class="btn btn-secondary" href="' + SUPPORT_URL + '" target="_blank" rel="noopener sponsored">Support Us</a>' : "") +
      "</div>" +
      "<p id=\"quiz-share-note\"></p>" +
      "</div>" +
      "<h2>Answer key</h2>" +
      '<table class="answer-key"><thead><tr><th>#</th><th>Question</th><th>Answer</th><th>Fact</th></tr></thead><tbody>' + keyRows + "</tbody></table>";

    recordPlay();
    el("quiz-retry-btn").addEventListener("click", startQuiz);
    el("quiz-card-btn").addEventListener("click", function () { shareScoreCard(level, suddenEnd, shareText, pageUrl, false); });
    el("quiz-card-dl-btn").addEventListener("click", function () { shareScoreCard(level, suddenEnd, shareText, pageUrl, true); });
    el("quiz-copy-btn").addEventListener("click", function () {
      var text = shareText + "\n" + pageUrl;
      var note = el("quiz-share-note");
      function done() { if (note) note.textContent = "Link copied — paste it anywhere to challenge a friend."; toast("Link copied!"); }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done, function () { fallbackCopy(text, done); });
      } else { fallbackCopy(text, done); }
    });
  }

  function shareScoreCard(level, suddenEnd, shareText, pageUrl, downloadOnly) {
    var note = el("quiz-share-note");
    var canvas = document.createElement("canvas");
    canvas.width = 1080; canvas.height = 1350;
    var c = canvas.getContext("2d");
    var grad = c.createLinearGradient(0, 0, 0, 1350);
    grad.addColorStop(0, "#0b1f14"); grad.addColorStop(1, "#123524");
    c.fillStyle = grad; c.fillRect(0, 0, 1080, 1350);
    c.strokeStyle = "#f5c542"; c.lineWidth = 10; c.strokeRect(36, 36, 1008, 1278);
    c.textAlign = "center";
    c.fillStyle = "#f5c542"; c.font = "bold 72px Arial, sans-serif";
    c.fillText("KickTrivia", 540, 170);
    c.fillStyle = "#ffffff"; c.font = "bold 54px Arial, sans-serif";
    wrapText(c, QUIZ.title, 540, 300, 900, 66);
    c.fillStyle = "#f5c542"; c.font = "bold 260px Arial, sans-serif";
    c.fillText(score + " / " + questions.length, 540, 760);
    c.fillStyle = "#ffffff"; c.font = "bold 64px Arial, sans-serif";
    c.fillText(level.label, 540, 870);
    // Result grid drawn as squares (emoji rendering varies by device).
    var sq = 56, gap = 14, totalW = questions.length * sq + (questions.length - 1) * gap;
    var sx = 540 - totalW / 2;
    questions.forEach(function (_, i) {
      c.fillStyle = results[i] === true ? "#2ecc71" : (results[i] === false ? "#e74c3c" : "#ecf0f1");
      c.fillRect(sx + i * (sq + gap), 920, sq, sq);
    });
    c.fillStyle = "#ffffff";
    c.font = "44px Arial, sans-serif";
    c.fillText(suddenEnd ? "Sudden Death survivor" : "Can you beat my score?", 540, 1060);
    c.fillStyle = "#9fe8bb"; c.font = "bold 46px Arial, sans-serif";
    c.fillText("kicktrivia-teal.vercel.app", 540, 1200);
    canvas.toBlob(function (blob) {
      if (!blob) { if (note) note.textContent = "Score card could not be created on this device."; return; }
      var file = null;
      try { file = new File([blob], "kicktrivia-score.png", { type: "image/png" }); } catch (e) { file = null; }
      if (!downloadOnly && file && navigator.canShare && navigator.canShare({ files: [file] }) && navigator.share) {
        navigator.share({ files: [file], text: shareText + "\n" + pageUrl }).catch(function () { downloadCard(blob, note); });
      } else {
        downloadCard(blob, note);
      }
    }, "image/png");
  }

  function downloadCard(blob, note) {
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "kicktrivia-score.png";
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
    if (note) note.textContent = "Score card downloaded — share it anywhere to challenge a friend.";
    toast("Score card ready!");
  }

  function wrapText(c, text, x, y, maxWidth, lineHeight) {
    var words = String(text).split(" "), line = "", yy = y;
    for (var i = 0; i < words.length; i++) {
      var test = line ? line + " " + words[i] : words[i];
      if (c.measureText(test).width > maxWidth && line) { c.fillText(line, x, yy); line = words[i]; yy += lineHeight; }
      else { line = test; }
    }
    if (line) c.fillText(line, x, yy);
  }

  function fallbackCopy(text, done) {
    var ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed"; ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand("copy"); done(); } catch (e) { /* clipboard unavailable */ }
    document.body.removeChild(ta);
  }

  // Honest local counter only: how many times this quiz was finished on THIS
  // device/browser. It is never presented as a site-wide total.
  function recordPlay() {
    try {
      var key = "kicktrivia-plays-" + QUIZ.id;
      var n = parseInt(localStorage.getItem(key) || "0", 10) + 1;
      localStorage.setItem(key, String(n));
      var slot = el("quiz-plays");
      if (slot) slot.textContent = "Finished on this device: " + n + (n === 1 ? " time." : " times.");
      // Honest per-device day streak: consecutive local calendar days with a
      // finished quiz (any quiz) on this browser. Never a site-wide claim.
      var today = new Date(); today.setHours(0, 0, 0, 0);
      var last = parseInt(localStorage.getItem("kicktrivia-last-day") || "0", 10);
      var days = parseInt(localStorage.getItem("kicktrivia-day-streak") || "0", 10);
      var diff = Math.round((today.getTime() - last) / 86400000);
      if (!last || diff > 1) days = 1;
      else if (diff === 1) days += 1;
      localStorage.setItem("kicktrivia-last-day", String(today.getTime()));
      localStorage.setItem("kicktrivia-day-streak", String(days));
      var ds = el("quiz-day-streak");
      if (ds) ds.textContent = days > 1
        ? "\u{1F525} " + days + "-day streak on this device — come back tomorrow to keep it alive."
        : "Come back tomorrow to start a day streak.";
    } catch (e) { /* storage unavailable — quiz still works */ }
  }

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  renderStart();
})();
