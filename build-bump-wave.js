'use strict';
// Bump-wave builder: takes earlier wave queues, drops anyone who replied (DNC),
// bounced, or already got the follow-up, and writes new bump queues capped per day.
// Overflow past the daily cap rolls into a second queue for the next send day.
const fs = require('fs');
const path = require('path');
const DIR = __dirname;

const CONFIG = JSON.parse(fs.readFileSync(path.join(DIR, 'config.json'), 'utf8'));
const SIG = `\n\n-- \n${CONFIG.from_name}\n${CONFIG.sig_title}\n${CONFIG.from_email} · ${CONFIG.site}\n${CONFIG.phone}`;
const CAP = CONFIG.daily_cap || 100;

const load = f => JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8'));
const dnc = new Set(
  fs.readFileSync(path.join(DIR, 'do-not-outbound.txt'), 'utf8')
    .split(/\r?\n/).map(s => s.trim().toLowerCase()).filter(s => s && !s.startsWith('#'))
);
// addresses already covered by another in-flight wave, plus permanent bounces
const extraSkip = new Set((CONFIG.skip_addresses || []).map(a => a.toLowerCase()));

function bump(orig, cohort) {
  const greet = (orig.body.split(/\r?\n/)[0] || 'Hi there,').trim();
  // CONFIG.bump_body: your follow-up copy. Keep it short; reuse the original greeting line.
  const body = `${greet}\n\n${CONFIG.bump_body}\n\n${CONFIG.from_first_name}${SIG}`;
  return { to: orig.to, subject: CONFIG.bump_subject || 're: ' + orig.subject, body, _cohort: cohort };
}

// [sourceQueueFile, cohortLabel] pairs, in priority order
const SOURCES = CONFIG.bump_sources; // e.g. [["wave1-queue.json", "w1"], ["wave2-queue.json", "w2"]]

const seen = new Set();
const out = [];
const stats = {};
for (const [file, cohort] of SOURCES) {
  let kept = 0, skipped = 0;
  for (const q of load(file)) {
    const a = q.to.toLowerCase();
    if (dnc.has(a) || extraSkip.has(a) || seen.has(a)) { skipped++; continue; }
    seen.add(a);
    out.push(bump(q, cohort));
    kept++;
  }
  stats[cohort] = { kept, skipped };
}

const day1 = out.slice(0, CAP).map(({ _cohort, ...q }) => q);
const day2 = out.slice(CAP).map(({ _cohort, ...q }) => q);
fs.writeFileSync(path.join(DIR, 'bump-day1-queue.json'), JSON.stringify(day1, null, 2));
if (day2.length) fs.writeFileSync(path.join(DIR, 'bump-day2-queue.json'), JSON.stringify(day2, null, 2));

console.log('cohorts:', JSON.stringify(stats, null, 1));
console.log(`day1: ${day1.length}  day2 overflow: ${day2.length}`);
if (day1[0]) console.log('\n--- SAMPLE ---\n' + day1[0].to + ' | ' + day1[0].subject + '\n' + day1[0].body);
