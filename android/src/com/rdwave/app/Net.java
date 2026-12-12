package com.rdwave.app;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.Closeable;
import java.io.EOFException;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.URL;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.zip.GZIPInputStream;

import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SNIHostName;
import javax.net.ssl.SNIServerName;
import javax.net.ssl.SSLParameters;
import javax.net.ssl.SSLPeerUnverifiedException;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.SSLSocketFactory;

/**
 * A small HTTP/1.1 client that dials IPv4 addresses first, giving each address a few seconds.
 * Some networks (a phone roaming in mainland China, for one) hand out IPv6 addresses that lead
 * nowhere. Android's own HTTP stack tries those first and waits on each one, so pages sat on
 * spinners although every server was reachable over IPv4.
 */
final class Net {
    static final int CONNECT_MS = 5000;

    private Net() { }

    /** Connects to host:port, IPv4 addresses first, and sets up TLS for https. */
    static Socket dial(String host, int port, boolean tls, int readMs) throws IOException {
        InetAddress[] all = InetAddress.getAllByName(host);
        List<InetAddress> order = new ArrayList<>();
        for (InetAddress a : all) if (a instanceof Inet4Address) order.add(a);
        for (InetAddress a : all) if (!(a instanceof Inet4Address)) order.add(a);
        IOException last = null;
        for (InetAddress a : order) {
            Socket s = new Socket();
            try {
                s.connect(new InetSocketAddress(a, port), CONNECT_MS);
                s.setTcpNoDelay(true);
                s.setSoTimeout(Math.min(readMs, 15000));
                Socket out = tls ? secure(s, host, port) : s;
                out.setSoTimeout(readMs);
                return out;
            } catch (SSLPeerUnverifiedException e) {
                quiet(s);
                throw e;
            } catch (IOException e) {
                last = e;
                quiet(s);
            }
        }
        throw last != null ? last : new UnknownHostException(host);
    }

    static Socket secure(Socket s, String host, int port) throws IOException {
        SSLSocket ss = (SSLSocket) ((SSLSocketFactory) SSLSocketFactory.getDefault()).createSocket(s, host, port, true);
        if (!isAddress(host)) {
            SSLParameters p = ss.getSSLParameters();
            p.setServerNames(Collections.<SNIServerName>singletonList(new SNIHostName(host)));
            ss.setSSLParameters(p);
        }
        ss.startHandshake();
        if (!HttpsURLConnection.getDefaultHostnameVerifier().verify(host, ss.getSession())) {
            quiet(ss);
            throw new SSLPeerUnverifiedException("The certificate isn't for " + host);
        }
        return ss;
    }

    static boolean isAddress(String host) {
        return host.indexOf(':') >= 0 || host.matches("[0-9.]+");
    }

    static void quiet(Closeable c) {
        try { if (c != null) c.close(); } catch (IOException ignored) { }
    }

    /** One request on its own connection; closing the response (or its body) closes the connection. */
    static Response request(String method, URL url, Map<String, String> headers, byte[] body, int readMs) throws IOException {
        final Conn c = new Conn(url, readMs);
        try {
            Response r = c.send(method, url, headers, body, false);
            final InputStream b = r.body;
            r.body = new FilterInputStream(b) {
                @Override
                public void close() { quiet(b); c.close(); }
            };
            r.conn = c;
            return r;
        } catch (IOException e) {
            c.close();
            throw e;
        }
    }

    static byte[] readAll(InputStream in, int max) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[16384];
        int n;
        while ((n = in.read(buf)) > 0) {
            out.write(buf, 0, n);
            if (out.size() > max) throw new IOException("The answer was too large.");
        }
        return out.toByteArray();
    }

    static void readFully(InputStream in, byte[] buf) throws IOException {
        int off = 0;
        while (off < buf.length) {
            int n = in.read(buf, off, buf.length - off);
            if (n < 0) throw new EOFException("The connection ended early.");
            off += n;
        }
    }

    // ------------------------------------------------------------------ answers

    static final class Response implements Closeable {
        int code;
        String reason = "";
        final Map<String, String> headers = new HashMap<>();   // lower-case names
        InputStream body;
        long length = -1;          // Content-Length, when given and the body isn't compressed
        boolean reusable;          // the connection can take another request once the body is read
        Conn conn;

        String header(String name) { return headers.get(name.toLowerCase(Locale.ROOT)); }

        @Override
        public void close() {
            quiet(body);
            if (conn != null) conn.close();
        }
    }

    // ------------------------------------------------------------------ a connection that can be reused

    static final class Conn implements Closeable {
        final String host;
        final int port;
        final boolean tls;
        final Socket socket;
        final InputStream in;
        final OutputStream out;
        volatile boolean closed;

        Conn(URL u, int readMs) throws IOException {
            host = u.getHost();
            tls = "https".equalsIgnoreCase(u.getProtocol());
            port = u.getPort() > 0 ? u.getPort() : (tls ? 443 : 80);
            socket = dial(host, port, tls, readMs);
            in = new BufferedInputStream(socket.getInputStream(), 65536);
            out = new BufferedOutputStream(socket.getOutputStream(), 8192);
        }

        boolean fits(URL u) {
            boolean t = "https".equalsIgnoreCase(u.getProtocol());
            int p = u.getPort() > 0 ? u.getPort() : (t ? 443 : 80);
            return !closed && t == tls && p == port && host.equalsIgnoreCase(u.getHost());
        }

        Response send(String method, URL u, Map<String, String> headers, byte[] body, boolean keepAlive) throws IOException {
            StringBuilder sb = new StringBuilder();
            String file = u.getFile();
            if (file == null || file.isEmpty()) file = "/";
            sb.append(method).append(' ').append(pathSafe(file)).append(" HTTP/1.1\r\n");
            sb.append("Host: ").append(host);
            if (port != (tls ? 443 : 80)) sb.append(':').append(port);
            sb.append("\r\n");
            boolean ua = false, ae = false;
            if (headers != null) for (Map.Entry<String, String> h : headers.entrySet()) {
                String k = h.getKey();
                if (k.equalsIgnoreCase("Host") || k.equalsIgnoreCase("Connection") || k.equalsIgnoreCase("Content-Length")
                        || k.equalsIgnoreCase("Transfer-Encoding")) continue;
                if (k.equalsIgnoreCase("User-Agent")) ua = true;
                if (k.equalsIgnoreCase("Accept-Encoding")) ae = true;
                sb.append(k).append(": ").append(h.getValue().replace("\r", "").replace("\n", "")).append("\r\n");
            }
            if (!ua) sb.append("User-Agent: RDWave/1.0 (Android)\r\n");
            if (!ae) sb.append("Accept-Encoding: gzip\r\n");
            sb.append("Connection: ").append(keepAlive ? "keep-alive" : "close").append("\r\n");
            if (body != null) sb.append("Content-Length: ").append(body.length).append("\r\n");
            else if ("POST".equals(method) || "PUT".equals(method)) sb.append("Content-Length: 0\r\n");
            sb.append("\r\n");
            out.write(sb.toString().getBytes(StandardCharsets.UTF_8));
            if (body != null) out.write(body);
            out.flush();

            Response r = new Response();
            do {
                String status = line(in);
                r.headers.clear();
                for (String l = line(in); !l.isEmpty(); l = line(in)) {
                    int c = l.indexOf(':');
                    if (c <= 0) continue;
                    String k = l.substring(0, c).trim().toLowerCase(Locale.ROOT), v = l.substring(c + 1).trim();
                    String had = r.headers.get(k);
                    r.headers.put(k, had == null ? v : had + ", " + v);
                }
                String[] parts = status.split(" ", 3);
                if (parts.length < 2 || !parts[0].startsWith("HTTP/")) throw new IOException("Not an HTTP answer.");
                try { r.code = Integer.parseInt(parts[1]); } catch (NumberFormatException e) { throw new IOException("Not an HTTP answer."); }
                r.reason = parts.length > 2 ? parts[2] : "";
            } while (r.code >= 100 && r.code < 200);

            boolean noBody = "HEAD".equals(method) || r.code == 204 || r.code == 304;
            String te = r.header("transfer-encoding"), cl = r.header("content-length");
            InputStream b;
            if (noBody) {
                b = new Fixed(in, 0);
                r.reusable = keepAlive;
            } else if (te != null && te.toLowerCase(Locale.ROOT).contains("chunked")) {
                b = new Chunked(in);
                r.reusable = keepAlive;
            } else if (cl != null) {
                try { r.length = Long.parseLong(cl.trim()); } catch (NumberFormatException e) { throw new IOException("Bad Content-Length."); }
                b = new Fixed(in, r.length);
                r.reusable = keepAlive;
            } else {
                b = new FilterInputStream(in) {
                    @Override
                    public void close() { }
                };
                r.reusable = false;
            }
            String connection = r.header("connection");
            if (connection != null && connection.toLowerCase(Locale.ROOT).contains("close")) r.reusable = false;
            if (!noBody && "gzip".equalsIgnoreCase(r.header("content-encoding"))) {
                b = new GZIPInputStream(b, 16384);
                r.headers.remove("content-encoding");
                r.headers.remove("content-length");
                r.length = -1;
            }
            r.body = b;
            return r;
        }

        @Override
        public void close() {
            closed = true;
            quiet(socket);
        }
    }

    /** Percent-encodes anything a request line can't carry as it is (spaces, non-ASCII). */
    static String pathSafe(String file) {
        StringBuilder sb = new StringBuilder();
        for (byte b : file.getBytes(StandardCharsets.UTF_8)) {
            int c = b & 0xff;
            if (c <= 0x20 || c >= 0x7f || c == '"' || c == '<' || c == '>' || c == '\\' || c == '^' || c == '`' || c == '{' || c == '|' || c == '}')
                sb.append('%').append(String.format(Locale.ROOT, "%02X", c));
            else sb.append((char) c);
        }
        return sb.toString();
    }

    static String line(InputStream in) throws IOException {
        ByteArrayOutputStream b = new ByteArrayOutputStream(128);
        int c;
        while ((c = in.read()) >= 0) {
            if (c == '\n') break;
            b.write(c);
            if (b.size() > 65536) throw new IOException("Header line too long.");
        }
        if (c < 0 && b.size() == 0) throw new EOFException("The server closed the connection.");
        String s = new String(b.toByteArray(), StandardCharsets.ISO_8859_1);
        return s.endsWith("\r") ? s.substring(0, s.length() - 1) : s;
    }

    /** The next n bytes; closing it doesn't close the connection. */
    static final class Fixed extends InputStream {
        final InputStream in;
        long left;

        Fixed(InputStream in, long n) { this.in = in; left = n; }

        @Override
        public int read() throws IOException {
            byte[] one = new byte[1];
            return read(one, 0, 1) < 0 ? -1 : one[0] & 0xff;
        }

        @Override
        public int read(byte[] b, int off, int len) throws IOException {
            if (left <= 0) return -1;
            int n = in.read(b, off, (int) Math.min(len, left));
            if (n < 0) throw new EOFException("The connection ended early.");
            left -= n;
            return n;
        }

        @Override
        public void close() { }
    }

    /** Transfer-Encoding: chunked. */
    static final class Chunked extends InputStream {
        final InputStream in;
        long left;
        boolean done;

        Chunked(InputStream in) { this.in = in; }

        @Override
        public int read() throws IOException {
            byte[] one = new byte[1];
            return read(one, 0, 1) < 0 ? -1 : one[0] & 0xff;
        }

        @Override
        public int read(byte[] b, int off, int len) throws IOException {
            if (done) return -1;
            if (left == 0) {
                String size = line(in);
                int semi = size.indexOf(';');
                if (semi >= 0) size = size.substring(0, semi);
                try { left = Long.parseLong(size.trim(), 16); } catch (NumberFormatException e) { throw new IOException("Bad chunk size."); }
                if (left == 0) {
                    while (!line(in).isEmpty()) { /* trailers */ }
                    done = true;
                    return -1;
                }
            }
            int n = in.read(b, off, (int) Math.min(len, left));
            if (n < 0) throw new EOFException("The connection ended early.");
            left -= n;
            if (left == 0) line(in);   // the CRLF after each chunk
            return n;
        }

        @Override
        public void close() { }
    }
}
