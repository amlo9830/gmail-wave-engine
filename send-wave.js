// Outbound sender: sends a queue of plain-text emails via the Gmail API with human pacing,
// then stamps a Google Sheets prospect tracker (DRAFT STAGED -> EMAILED).
//
// Usage:
//   node send-wave.js --queue wave-queue.json --test   (sends first email to SELF only)
//   node send-wave.js --queue wave-queue.json          (sends all, spaced minutes apart)
//
// Flags:
//   --gap N            minimum minutes between sends (random +0..1 min jitter, default 4)
//   --sheet ID         tracker spreadsheet id (default from config.json)
//   --tabs "A,B"       tracker tab names to stamp
//   --trackers "id=TabA,TabB;id2=TabC"  stamp across several spreadsheets in one wave
//   --stamp-only       recovery mode: stamp tracker for queue addrs already in send-log, send nothing
'use strict';
const fs = require('fs');
const path = require('path');
const { google } = require('googleapis');

const DIR = __dirname;
const CONFIG = JSON.parse(fs.readFileSync(path.join(DIR, 'config.json'), 'utf8'));
const SELF = CONFIG.from_email;
const FROM_NAME = CONFIG.from_name;
const SECRETS = path.join(DIR, 'secrets');
const OAUTH = JSON.parse(fs.readFileSync(path.join(SECRETS, 'oauth-client.json'), 'utf8'));
const SEND_TOKEN = JSON.parse(fs.readFileSync(path.join(SECRETS, 'gmail-send-token.json'), 'utf8'));
const SHEET_TOKEN = JSON.parse(fs.readFileSync(path.join(SECRETS, 'sheets-token.json'), 'utf8'));
const LOG = path.join(DIR, 'send-log.txt');
const DNC_FILE = path.join(DIR, 'do-not-outbound.txt');
const TOUCH_CAP = CONFIG.touch_cap || 3; // after N outbound touches (initial + bumps), suppress + add to DNC

// Suppression: do-not-outbound list + touch cap counted from send-log.
function loadDNC() {
  try { return new Set(fs.readFileSync(DNC_FILE, 'utf8').split(/\r?\n/).map(s => s.trim().toLowerCase()).filter(s => s && !s.startsWith('#'))); }
  catch { return new Set(); }
}
function addDNC(addr) { try { fs.appendFileSync(DNC_FILE, addr.toLowerCase() + '\n'); } catch {} }
function sendCounts() {
  const m = {};
  const t = fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8') : '';
  for (const x of t.matchAll(/SENT \d+\/\d+ -> ([^\s(]+)/g)) { const a = x[1].toLowerCase(); m[a] = (m[a] || 0) + 1; }
  return m;
}

const args = process.argv.slice(2);
const TEST = args.includes('--test');
const STAMP_ONLY = args.includes('--stamp-only');
const gIdx = args.indexOf('--gap');
const GAP_MS = (gIdx >= 0 ? parseFloat(args[gIdx + 1]) : 4) * 60000;
const qIdx = args.indexOf('--queue');
const QUEUE_FILE = path.join(DIR, qIdx >= 0 ? args[qIdx + 1] : 'wave-queue.json');
const sIdx = args.indexOf('--sheet');
const TRACKER_SHEET = sIdx >= 0 ? args[sIdx + 1] : CONFIG.tracker_sheet_id;
const tIdx = args.indexOf('--tabs');
const TRACKER_TABS = tIdx >= 0
  ? args[tIdx + 1].split(',').map(s => s.trim()).filter(Boolean)
  : CONFIG.tracker_tabs;
// --trackers "sheetId=TabA,TabB;sheetId2=TabC" stamps across several spreadsheets in one wave
const kIdx = args.indexOf('--trackers');
const TRACKERS = kIdx >= 0
  ? args[kIdx + 1].split(';').map(p => {
      const eq = p.indexOf('=');
      return { sheet: p.slice(0, eq).trim(), tabs: p.slice(eq + 1).split(',').map(s => s.trim()).filter(Boolean) };
    })
  : [{ sheet: TRACKER_SHEET, tabs: TRACKER_TABS }];

function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}`;
  console.log(line);
  fs.appendFileSync(LOG, line + '\n');
}

function makeAuth(token) {
  const cfg = OAUTH.installed || OAUTH.web || OAUTH;
  const auth = new google.auth.OAuth2(cfg.client_id, cfg.client_secret);
  auth.setCredentials({ refresh_token: token.refresh_token });
  return auth;
}

function mime(to, subject, body) {
  const msg = [
    `From: ${FROM_NAME} <${SELF}>`,
    `To: ${to}`,
    `Subject: =?UTF-8?B?${Buffer.from(subject, 'utf8').toString('base64')}?=`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(body, 'utf8').toString('base64'),
  ].join('\r\n');
  return Buffer.from(msg, 'utf8').toString('base64url');
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function stampTracker(sentToList) {
  // Replace "DRAFT STAGED <date>" with "EMAILED <today>" in Notes for rows whose Email col matches a sent address.
  const sheets = google.sheets({ version: 'v4', auth: makeAuth(SHEET_TOKEN) });
  const today = new Date().toISOString().slice(0, 10);
  const sent = new Set(sentToList.map(e => e.toLowerCase()));
  for (const trk of TRACKERS) for (const tab of trk.tabs) {
    const res = await sheets.spreadsheets.values.get({ spreadsheetId: trk.sheet, range: `${tab}!A1:L2000` });
    const rows = res.data.values || [];
    const header = rows[0].map(h => (h || '').toLowerCase().trim());
    const emailCol = header.findIndex(h => h === 'email');
    const notesCol = header.findIndex(h => h.includes('note'));
    let statusCol = header.findIndex(h => h === 'status');
    if (statusCol === -1) statusCol = header.findIndex(h => h.endsWith('status') && !h.includes('site'));
    const colLetter = c => String.fromCharCode(65 + c);
    const data = [];
    rows.forEach((row, i) => {
      if (i === 0) return;
      const email = (row[emailCol] || '').toLowerCase().trim();
      const notes = row[notesCol] || '';
      if (email && sent.has(email) && /DRAFT STAGED (\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{4})/.test(notes)) {
        const newNotes = notes.replace(/DRAFT STAGED (\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{4})/g, `EMAILED ${today} (auto-send)`);
        data.push({ range: `${tab}!${colLetter(notesCol)}${i + 1}`, values: [[newNotes]] });
        const st = row[statusCol] || '';
        if (/not contacted|demo built/i.test(st)) {
          data.push({ range: `${tab}!${colLetter(statusCol)}${i + 1}`, values: [['Contacted (emailed)']] });
        }
        log(`TRACKER ${tab} r${i + 1}: ${row[0]} stamped EMAILED`);
      }
    });
    if (data.length) {
      await sheets.spreadsheets.values.batchUpdate({
        spreadsheetId: trk.sheet, requestBody: { valueInputOption: 'RAW', data },
      });
    }
  }
}

async function main() {
  const queue = JSON.parse(fs.readFileSync(QUEUE_FILE, 'utf8'));
  const gmail = google.gmail({ version: 'v1', auth: makeAuth(SEND_TOKEN) });
  log(`START ${TEST ? 'TEST' : 'LIVE'} queue=${path.basename(QUEUE_FILE)} count=${queue.length}`);

  if (STAMP_ONLY) {
    // only SENT lines logged under a START for THIS queue file (bump addrs also appear from earlier waves)
    const sentHere = new Set(); let cur = null;
    for (const line of fs.readFileSync(LOG, 'utf8').split(/\r?\n/)) {
      const st = line.match(/START \w+ queue=(\S+)/); if (st) { cur = st[1]; continue; }
      const m = line.match(/SENT \d+\/\d+ -> ([^\s(]+)/);
      if (m && cur === path.basename(QUEUE_FILE)) sentHere.add(m[1].toLowerCase());
    }
    const done = queue.map(q => q.to).filter(a => sentHere.has(a.toLowerCase()));
    log(`STAMP-ONLY: ${done.length}/${queue.length} queue addrs found in send-log`);
    await stampTracker(done); log('TRACKER DONE');
    return;
  }

  if (TEST) {
    const q = queue[0];
    const res = await gmail.users.messages.send({
      userId: 'me',
      requestBody: { raw: mime(SELF, '[TEST] ' + q.subject, q.body) },
    });
    log(`TEST SENT to self: ${res.data.id}`);
    return;
  }

  const dnc = loadDNC();
  const counts = sendCounts();
  const sentTo = [];
  for (let i = 0; i < queue.length; i++) {
    const q = queue[i];
    const addr = q.to.toLowerCase();
    if (dnc.has(addr)) { log(`SKIP DNC -> ${q.to}`); continue; }
    if ((counts[addr] || 0) >= TOUCH_CAP) {
      log(`SKIP ${TOUCH_CAP}-TOUCH CAP -> ${q.to} (adding to DNC)`);
      if (!dnc.has(addr)) { addDNC(addr); dnc.add(addr); }
      continue;
    }
    try {
      const res = await gmail.users.messages.send({
        userId: 'me',
        requestBody: { raw: mime(q.to, q.subject, q.body) },
      });
      sentTo.push(q.to);
      counts[addr] = (counts[addr] || 0) + 1;
      log(`SENT ${i + 1}/${queue.length} -> ${q.to} (${res.data.id})`);
      if (counts[addr] >= TOUCH_CAP) { addDNC(addr); dnc.add(addr); log(`DNC ADD -> ${q.to} (hit ${TOUCH_CAP} touches)`); }
      // stamp per send so a killed run leaves the tracker accurate
      try { await stampTracker([q.to]); } catch (e) { log(`TRACKER FAIL (per-send) ${q.to}: ${e.message}`); }
    } catch (e) {
      log(`FAIL ${i + 1}/${queue.length} -> ${q.to}: ${e.message}`);
    }
    if (i < queue.length - 1) {
      const wait = GAP_MS + Math.floor(Math.random() * 60000); // gap..gap+1 min
      log(`wait ${Math.round(wait / 1000)}s`);
      await sleep(wait);
    }
  }
  log(`SEND DONE: ${sentTo.length}/${queue.length} delivered to Gmail API`);
  try { await stampTracker(sentTo); log('TRACKER DONE'); }
  catch (e) { log(`TRACKER FAIL: ${e.message}`); }
}

main().catch(e => { log('FATAL: ' + e.message); process.exit(1); });
