// Dump a prospect tracker spreadsheet to the console for inspection.
// Usage: node read-tracker.js [spreadsheetId]
'use strict';
const fs = require('fs');
const path = require('path');
const { google } = require('googleapis');

const DIR = __dirname;
const CONFIG = JSON.parse(fs.readFileSync(path.join(DIR, 'config.json'), 'utf8'));
const SECRETS = path.join(DIR, 'secrets');
const OAUTH = JSON.parse(fs.readFileSync(path.join(SECRETS, 'oauth-client.json'), 'utf8'));
const SHEET_TOKEN = JSON.parse(fs.readFileSync(path.join(SECRETS, 'sheets-token.json'), 'utf8'));
const SHEET = process.argv[2] || CONFIG.tracker_sheet_id;

function makeAuth(token) {
  const cfg = OAUTH.installed || OAUTH.web || OAUTH;
  const auth = new google.auth.OAuth2(cfg.client_id, cfg.client_secret);
  auth.setCredentials({ refresh_token: token.refresh_token });
  return auth;
}

(async () => {
  const sheets = google.sheets({ version: 'v4', auth: makeAuth(SHEET_TOKEN) });
  const meta = await sheets.spreadsheets.get({ spreadsheetId: SHEET });
  const tabs = meta.data.sheets.map(s => s.properties.title);
  console.log('TABS:', JSON.stringify(tabs));
  for (const tab of tabs) {
    const res = await sheets.spreadsheets.values.get({ spreadsheetId: SHEET, range: `${tab}!A1:N200` });
    const rows = res.data.values || [];
    console.log(`\n===== ${tab} (${rows.length} rows) =====`);
    console.log('HEADER:', JSON.stringify(rows[0] || []));
    rows.slice(1).forEach((r, i) => {
      if (r.join('').trim()) console.log(`r${i + 2}:`, JSON.stringify(r));
    });
  }
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
