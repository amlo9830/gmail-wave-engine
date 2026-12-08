'use strict';
// Stage bump notes in one or more Google Sheets prospect trackers:
// append "BUMP DRAFT STAGED <date>" to each queued row's Notes, matched by Email.
// send-wave.js later flips "DRAFT STAGED <date>" to "EMAILED <date> (auto-send)" after each send.
const fs = require('fs');
const path = require('path');
const DIR = __dirname;
const { google } = require('googleapis');

const CONFIG = JSON.parse(fs.readFileSync(path.join(DIR, 'config.json'), 'utf8'));
const SECRETS = path.join(DIR, 'secrets');
const OAUTH = JSON.parse(fs.readFileSync(path.join(SECRETS, 'oauth-client.json'), 'utf8'));
const SHEET_TOKEN = JSON.parse(fs.readFileSync(path.join(SECRETS, 'sheets-token.json'), 'utf8'));

const TODAY = new Date().toISOString().slice(0, 10);
const load = f => JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8'));

// queue file -> note; CONFIG.stage_queues = [["bump-day1-queue.json","W-D1"],["bump-day2-queue.json","W-D2"]]
const notes = new Map(); // email -> note
for (const [file, label] of CONFIG.stage_queues) {
  if (!fs.existsSync(path.join(DIR, file))) continue;
  for (const q of load(file)) notes.set(q.to.toLowerCase(), `${label} BUMP DRAFT STAGED ${TODAY}`);
}

function makeAuth(token) {
  const cfg = OAUTH.installed || OAUTH.web || OAUTH;
  const auth = new google.auth.OAuth2(cfg.client_id, cfg.client_secret);
  auth.setCredentials({ refresh_token: token.refresh_token });
  return auth;
}

async function stampSheet(sheets, sheetId, tab) {
  const res = await sheets.spreadsheets.values.get({ spreadsheetId: sheetId, range: `${tab}!A1:L2000` });
  const rows = res.data.values || [];
  const header = rows[0].map(h => (h || '').toLowerCase().trim());
  const emailCol = header.findIndex(h => h === 'email');
  const notesCol = header.findIndex(h => h.includes('note'));
  if (emailCol < 0 || notesCol < 0) throw new Error(`${tab}: header columns not found: ` + rows[0].join(', '));
  const colLetter = c => String.fromCharCode(65 + c);

  const data = [];
  let staged = 0, already = 0;
  rows.forEach((row, i) => {
    if (i === 0) return;
    const e = (row[emailCol] || '').toLowerCase().trim();
    const note = notes.get(e);
    if (!note) return;
    const cur = row[notesCol] || '';
    if (cur.includes(note)) { already++; return; }
    data.push({ range: `${tab}!${colLetter(notesCol)}${i + 1}`, values: [[cur ? cur + ' + ' + note : note]] });
    staged++;
    notes.delete(e); // first matching row only
  });

  for (let i = 0; i < data.length; i += 100) {
    await sheets.spreadsheets.values.batchUpdate({
      spreadsheetId: sheetId, requestBody: { valueInputOption: 'RAW', data: data.slice(i, i + 100) },
    });
  }
  console.log(`${tab}: staged ${staged}, already ${already}`);
}

async function main() {
  const sheets = google.sheets({ version: 'v4', auth: makeAuth(SHEET_TOKEN) });
  // CONFIG.trackers = [{ "sheet_id": "...", "tabs": ["Prospects"] }]
  for (const trk of CONFIG.trackers) for (const tab of trk.tabs) {
    await stampSheet(sheets, trk.sheet_id, tab);
  }
  const left = [...notes.keys()];
  if (left.length) console.log('NO SHEET ROW FOUND for:', left.join(', '));
}
main().catch(e => { console.error('FATAL:', e.message); process.exit(1); });
