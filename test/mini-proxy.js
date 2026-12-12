// A tiny HTTP proxy that logs what goes through it, for checking that downloads use the proxy.
//   node mini-proxy.js [port]
'use strict';
const http = require('http');
const net = require('net');
const PORT = parseInt(process.argv[2] || '18799', 10);
let total = 0;

const server = http.createServer((req, res) => {
  // Plain-HTTP targets arrive as absolute URLs: GET http://host:port/path
  const u = new URL(req.url);
  // Everything is forwarded to this machine's 127.0.0.1, whatever host the link names.
  const up = http.request({ host: '127.0.0.1', port: u.port || 80, path: u.pathname + u.search, method: req.method, headers: req.headers }, r => {
    res.writeHead(r.statusCode, r.headers);
    let n = 0;
    r.on('data', c => { n += c.length; total += c.length; });
    r.pipe(res);
    res.on('close', () => console.log(`PROXIED ${req.method} ${u.pathname} range=${req.headers.range || '-'} bytes=${n} total=${total}`));
  });
  up.on('error', e => { console.log(`UPSTREAM ERROR ${req.method} ${req.url}: ${e.message}`); res.writeHead(502); res.end(String(e)); });
  req.pipe(up);
});
// HTTPS targets come as CONNECT tunnels.
server.on('connect', (req, sock, head) => {
  const [h, p] = req.url.split(':');
  const up = net.connect(+p || 443, h, () => { sock.write('HTTP/1.1 200 Connection Established\r\n\r\n'); up.write(head); up.pipe(sock); sock.pipe(up); });
  up.on('error', () => sock.destroy());
  console.log(`CONNECT ${req.url}`);
});
server.listen(PORT, '127.0.0.1', () => console.log(`proxy on 127.0.0.1:${PORT}`));
