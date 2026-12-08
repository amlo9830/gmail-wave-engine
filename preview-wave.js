// Render a queue JSON into a readable preview file for a human pass before sending.
// Usage: node preview-wave.js wave-queue.json  -> writes wave-preview.txt
'use strict';
const fs = require('fs');
const path = require('path');

const qName = process.argv[2] || 'wave-queue.json';
const qPath = path.join(__dirname, qName);
const outPath = qPath.replace('-queue.json', '-preview.txt');
const queue = JSON.parse(fs.readFileSync(qPath, 'utf8'));

const lines = [`EMAIL PREVIEW: ${qName} (${queue.length} emails)`, '='.repeat(70), ''];
queue.forEach((q, i) => {
  lines.push(`[${i + 1}/${queue.length}] TO: ${q.to}`);
  lines.push(`SUBJECT: ${q.subject}`);
  lines.push('-'.repeat(70));
  lines.push(q.body);
  lines.push('');
  lines.push('='.repeat(70));
  lines.push('');
});
fs.writeFileSync(outPath, lines.join('\r\n'), 'utf8');
console.log(`Preview written: ${outPath}`);
