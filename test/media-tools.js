// Helpers for testing part downloads with real video files.
//   node media-tools.js slice <src> <dst> <MiB>      copy the first MiB of a file
//   node media-tools.js m2ts2ts <src.m2ts> <dst.ts>  drop the 4-byte M2TS prefix from each packet
//   node media-tools.js zeros <file> <MiB>            how many of the first MiB are all-zero 1 MiB blocks
//   node media-tools.js compare <partial> <source>   1 MiB pieces: identical / empty / wrong
'use strict';
const fs = require('fs');
const MiB = 1024 * 1024;
const [cmd, a, b, c] = process.argv.slice(2);

function readAt(fd, pos, n) {
  const buf = Buffer.alloc(n);
  const got = fs.readSync(fd, buf, 0, n, pos);
  return got === n ? buf : buf.subarray(0, got);
}
const isZero = buf => { for (let i = 0; i < buf.length; i++) if (buf[i]) return false; return true; };

if (cmd === 'slice') {
  const total = parseInt(c, 10) * MiB;
  const src = fs.openSync(a, 'r'), dst = fs.openSync(b, 'w');
  for (let p = 0; p < total; p += 8 * MiB) {
    const buf = readAt(src, p, Math.min(8 * MiB, total - p));
    fs.writeSync(dst, buf, 0, buf.length, p);
    if (buf.length === 0) break;
  }
  fs.closeSync(src); fs.closeSync(dst);
  console.log(`sliced ${fs.statSync(b).size} bytes to ${b}`);
} else if (cmd === 'm2ts2ts') {
  const data = fs.readFileSync(a);
  let s = 0;
  while (s < 1000 && !(data[s + 4] === 0x47 && data[s + 196] === 0x47)) s++;
  const n = Math.floor((data.length - s) / 192);
  const out = Buffer.alloc(n * 188);
  for (let i = 0; i < n; i++) data.copy(out, i * 188, s + i * 192 + 4, s + i * 192 + 192);
  fs.writeFileSync(b, out);
  console.log(`wrote ${n} TS packets (${out.length} bytes) to ${b}`);
} else if (cmd === 'zeros') {
  const fd = fs.openSync(a, 'r');
  const blocks = parseInt(b, 10);
  let zero = 0, firstZero = -1;
  for (let i = 0; i < blocks; i++) {
    if (isZero(readAt(fd, i * MiB, MiB))) { zero++; if (firstZero < 0) firstZero = i; }
  }
  console.log(`${zero} of the first ${blocks} MiB blocks are empty${firstZero >= 0 ? ' (first at MiB ' + firstZero + ')' : ''}`);
} else if (cmd === 'compare') {
  const pf = fs.openSync(a, 'r'), sf = fs.openSync(b, 'r');
  const size = fs.statSync(b).size;
  if (fs.statSync(a).size !== size) { console.log(`FAIL size ${fs.statSync(a).size} != ${size}`); process.exit(1); }
  let same = 0, empty = 0, wrong = 0;
  const ranges = [];
  for (let p = 0; p < size; p += MiB) {
    const x = readAt(pf, p, MiB), y = readAt(sf, p, MiB);
    let kind;
    if (x.equals(y)) kind = 'same';
    else if (isZero(x)) kind = 'empty';
    else kind = 'wrong';
    if (kind === 'same') same++; else if (kind === 'empty') empty++; else wrong++;
    const last = ranges[ranges.length - 1];
    if (last && last.kind === kind) last.end = p + y.length; else ranges.push({ kind, start: p, end: p + y.length });
  }
  console.log(`pieces: ${same} identical, ${empty} not downloaded, ${wrong} WRONG`);
  console.log('identical ranges: ' + ranges.filter(r => r.kind === 'same').map(r => `${(r.start / MiB).toFixed(0)}-${(r.end / MiB).toFixed(0)} MiB`).join(', '));
  if (wrong) { console.log('wrong ranges: ' + ranges.filter(r => r.kind === 'wrong').map(r => `${r.start}-${r.end}`).join(', ')); process.exit(1); }
}
