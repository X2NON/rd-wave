// Checks that a file downloaded from mock-rd.js is byte-for-byte what the mock serves.
//   node verify.js <file> <expected size in MB>
'use strict';
const fs = require('fs');
const [file, mb] = [process.argv[2], parseInt(process.argv[3], 10)];
const expected = mb * 1024 * 1024;
const size = fs.statSync(file).size;
if (size !== expected) { console.log(`FAIL size ${size} != ${expected}: ${file}`); process.exit(1); }
const fd = fs.openSync(file, 'r');
const CH = 1024 * 1024;
const buf = Buffer.alloc(CH);
let pos = 0, bad = -1;
while (pos < size && bad < 0) {
  const n = fs.readSync(fd, buf, 0, CH, pos);
  for (let i = 0; i < n; i++) {
    const o = pos + i;
    if (buf[i] !== (((o >>> 16) * 31 + (o & 0xffff) * 7 + (o >>> 8)) & 0xff)) { bad = o; break; }
  }
  pos += n;
}
fs.closeSync(fd);
if (bad >= 0) { console.log(`FAIL content differs at byte ${bad}: ${file}`); process.exit(1); }
console.log(`OK ${size} bytes verified: ${file}`);
