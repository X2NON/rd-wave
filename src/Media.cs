using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Win32.SafeHandles;

namespace RdPlayer
{
    /// <summary>Sorted, non-overlapping byte ranges [start, end).</summary>
    public class RangeSet
    {
        public readonly List<long[]> Items = new List<long[]>();

        public static RangeSet All(long size)
        {
            RangeSet r = new RangeSet();
            r.Add(0, size);
            return r;
        }

        public RangeSet Clone()
        {
            RangeSet r = new RangeSet();
            foreach (long[] x in Items) r.Items.Add(new long[] { x[0], x[1] });
            return r;
        }

        public long Total
        {
            get
            {
                long t = 0;
                foreach (long[] x in Items) t += x[1] - x[0];
                return t;
            }
        }

        public void Add(long a, long b)
        {
            if (b <= a) return;
            int i = 0;
            while (i < Items.Count && Items[i][1] < a) i++;
            long na = a, nb = b;
            int j = i;
            while (j < Items.Count && Items[j][0] <= b)
            {
                na = Math.Min(na, Items[j][0]);
                nb = Math.Max(nb, Items[j][1]);
                j++;
            }
            Items.RemoveRange(i, j - i);
            Items.Insert(i, new long[] { na, nb });
        }

        public RangeSet Union(RangeSet o)
        {
            RangeSet r = Clone();
            if (o != null) foreach (long[] x in o.Items) r.Add(x[0], x[1]);
            return r;
        }

        public RangeSet Complement(long size)
        {
            RangeSet r = new RangeSet();
            long p = 0;
            foreach (long[] x in Items)
            {
                if (x[0] > p) r.Add(p, Math.Min(x[0], size));
                p = Math.Max(p, x[1]);
            }
            if (p < size) r.Add(p, size);
            return r;
        }

        public RangeSet Intersect(RangeSet o, long size)
        {
            return Complement(size).Union(o.Complement(size)).Complement(size);
        }

        public RangeSet Subtract(RangeSet o, long size)
        {
            return Intersect(o.Complement(size), size);
        }

        /// <summary>Widens every range to whole pieces.</summary>
        public RangeSet AlignOut(long piece, long size)
        {
            RangeSet r = new RangeSet();
            foreach (long[] x in Items) r.Add(x[0] / piece * piece, Math.Min(size, (x[1] + piece - 1) / piece * piece));
            return r;
        }

        public object ToJson()
        {
            return Items.Select(x => (object)new object[] { x[0], x[1] }).ToArray();
        }

        public static RangeSet FromJson(object o)
        {
            if (o == null) return null;
            RangeSet r = new RangeSet();
            foreach (object x in Json.Arr(o))
            {
                object[] p = Json.Arr(x);
                if (p.Length == 2) r.Add(Json.ToLong(p[0]), Json.ToLong(p[1]));
            }
            return r;
        }

        public override string ToString()
        {
            return string.Join(",", Items.Select(x => x[0] + "-" + x[1]));
        }
    }

    /// <summary>Reads byte ranges of a remote file over HTTP.</summary>
    public class RangeReader
    {
        readonly HttpClient http;
        readonly string url;
        public readonly long Size;

        public RangeReader(HttpClient http, string url, long size)
        {
            this.http = http;
            this.url = url;
            Size = size;
        }

        public async Task<byte[]> Read(long offset, long count)
        {
            if (offset < 0) offset = 0;
            if (offset >= Size || count <= 0) return new byte[0];
            if (count > Size - offset) count = Size - offset;
            if (count > (256L << 20)) throw new InvalidDataException("The file's index is unusually large.");
            HttpRequestMessage req = new HttpRequestMessage(HttpMethod.Get, url);
            req.Headers.Range = new RangeHeaderValue(offset, offset + count - 1);
            using (HttpResponseMessage resp = await http.SendAsync(req, HttpCompletionOption.ResponseHeadersRead))
            {
                int st = (int)resp.StatusCode;
                if (st != 206 && !(st == 200 && offset == 0 && count == Size))
                    throw new InvalidDataException(st == 200 ? "The server doesn't allow downloading part of a file." : "The server answered " + st + ".");
                using (Stream s = await resp.Content.ReadAsStreamAsync())
                {
                    byte[] buf = new byte[count];
                    int got = 0;
                    while (got < count)
                    {
                        int n = await s.ReadAsync(buf, got, (int)Math.Min(1 << 20, count - got));
                        if (n <= 0) break;
                        got += n;
                    }
                    if (got < count) Array.Resize(ref buf, got);
                    return buf;
                }
            }
        }
    }

    /// <summary>
    /// Maps playback time to byte positions using the video's own seek index:
    /// MKV/WebM Cues, MP4 sample tables, or MPEG-TS/M2TS clock references.
    /// Also lists the bytes a player needs besides the part itself (headers, index, tail).
    /// </summary>
    public class MediaIndex
    {
        const double Margin = 3.0;
        const long MiB = 1L << 20;
        static readonly double PcrWrap = 8589934592.0 / 90000.0;

        public string Kind;
        public double Duration;
        public bool Exact;
        public long Size;
        public readonly RangeSet Meta = new RangeSet();

        readonly List<double> times = new List<double>();
        readonly List<long> offsets = new List<long>();
        RangeReader reader;

        public static async Task<MediaIndex> Probe(HttpClient http, string url, long size)
        {
            MediaIndex m = new MediaIndex();
            m.Size = size;
            m.reader = new RangeReader(http, url, size);
            byte[] head = await m.reader.Read(0, Math.Min(size, 4 * MiB));
            int sync, stride;
            if (head.Length >= 4 && head[0] == 0x1A && head[1] == 0x45 && head[2] == 0xDF && head[3] == 0xA3) await m.ProbeMkv(head);
            else if (head.Length >= 12 && IsMp4Box(Encoding.ASCII.GetString(head, 4, 4))) await m.ProbeMp4(head);
            else if (FindSync(head, 0, 0, out sync, out stride)) await m.ProbeTs(head, stride);
            else throw new NotSupportedException("unknown container");
            if (m.Duration <= 1) throw new NotSupportedException("length unknown");
            m.Meta.Add(Math.Max(0, size - MiB), size);
            return m;
        }

        public int Points
        {
            get { return times.Count; }
        }

        /// <summary>The bytes that hold [from, to], with a few seconds to spare on each side.</summary>
        public async Task<long[]> Span(double from, double to)
        {
            long a, b;
            if (Kind == "ts")
            {
                a = from <= Margin ? 0 : Math.Max(0, await TsFind(from - Margin, true) - MiB);
                b = to >= Duration - Margin ? Size : Math.Min(Size, await TsFind(to + Margin, false) + 2 * MiB);
            }
            else
            {
                a = StartOffset(from);
                b = EndOffset(to);
            }
            if (b <= a) b = Math.Min(Size, a + MiB);
            return new long[] { a, b };
        }

        /// <summary>Roughly how many bytes a part needs, for showing while the user types.</summary>
        public long Estimate(double from, double to)
        {
            long a, b;
            if (Kind == "ts")
            {
                a = from <= Margin ? 0 : Clamp((long)(Size * (from - Margin) / Duration));
                b = to >= Duration - Margin ? Size : Clamp((long)(Size * (to + Margin) / Duration));
            }
            else
            {
                a = StartOffset(from);
                b = EndOffset(to);
            }
            RangeSet r = new RangeSet();
            r.Add(a, b);
            return r.Union(Meta).Total;
        }

        long Clamp(long v)
        {
            return Math.Max(0, Math.Min(Size, v));
        }

        long StartOffset(double t)
        {
            if (t <= Margin) return 0;
            double tt = t - Margin;
            if (Exact)
            {
                int i = LastAtOrBefore(tt);
                return i < 0 ? 0 : offsets[i];
            }
            return Clamp((long)(Size * (tt / Duration - 0.015)));
        }

        long EndOffset(double t)
        {
            if (t >= Duration - Margin) return Size;
            double tt = t + Margin;
            if (Exact)
            {
                int i = LastAtOrBefore(tt) + 2;   // the next keyframe after tt, and one more to be safe
                return i < offsets.Count ? offsets[i] : Size;
            }
            return Clamp((long)(Size * (tt / Duration + 0.015)));
        }

        int LastAtOrBefore(double t)
        {
            int lo = 0, hi = times.Count - 1, ans = -1;
            while (lo <= hi)
            {
                int mid = (lo + hi) / 2;
                if (times[mid] <= t) { ans = mid; lo = mid + 1; }
                else hi = mid - 1;
            }
            return ans;
        }

        void AddPoint(double sec, long off)
        {
            if (times.Count > 0 && (sec <= times[times.Count - 1] || off <= offsets[offsets.Count - 1])) return;
            times.Add(sec);
            offsets.Add(off);
        }

        async Task<byte[]> Slice(byte[] head, long pos, long len)
        {
            if (pos >= 0 && pos + len <= head.Length)
            {
                byte[] b = new byte[len];
                Array.Copy(head, pos, b, 0, len);
                return b;
            }
            return await reader.Read(pos, len);
        }

        static ulong BE(byte[] b, int p, int n)
        {
            ulong v = 0;
            for (int i = 0; i < n && p + i < b.Length; i++) v = (v << 8) | b[p + i];
            return v;
        }

        // ------------------------------------------------------------------ Matroska / WebM

        const uint IdEbml = 0x1A45DFA3, IdSegment = 0x18538067, IdSeekHead = 0x114D9B74, IdInfo = 0x1549A966,
            IdTracks = 0x1654AE6B, IdCues = 0x1C53BB6B, IdCluster = 0x1F43B675;

        double mkvScale = 1000000, mkvDur = -1;
        ulong mkvVideo;

        struct El
        {
            public uint Id;
            public int Data;
            public int Len;
        }

        static bool ReadId(byte[] b, int p, int end, out uint id, out int len)
        {
            id = 0;
            len = 0;
            if (p >= end) return false;
            byte f = b[p];
            if (f >= 0x80) len = 1;
            else if (f >= 0x40) len = 2;
            else if (f >= 0x20) len = 3;
            else if (f >= 0x10) len = 4;
            else return false;
            if (p + len > end) return false;
            for (int i = 0; i < len; i++) id = (id << 8) | b[p + i];
            return true;
        }

        static bool ReadSize(byte[] b, int p, int end, out long size, out int len)
        {
            size = 0;
            len = 0;
            if (p >= end) return false;
            int f = b[p];
            int l = 1, mask = 0x80;
            while (l <= 8 && (f & mask) == 0)
            {
                l++;
                mask >>= 1;
            }
            if (l > 8 || p + l > end) return false;
            long v = f & (mask - 1);
            bool allOnes = v == mask - 1;
            for (int i = 1; i < l; i++)
            {
                v = (v << 8) | b[p + i];
                if (b[p + i] != 0xFF) allOnes = false;
            }
            len = l;
            size = allOnes ? -1 : v;
            return true;
        }

        static IEnumerable<El> Children(byte[] b, int p, int end)
        {
            while (p < end)
            {
                uint id;
                int il, sl;
                long sz;
                if (!ReadId(b, p, end, out id, out il) || !ReadSize(b, p + il, end, out sz, out sl)) yield break;
                int data = p + il + sl;
                long len = sz < 0 ? end - data : Math.Min(sz, end - data);
                if (len < 0) yield break;
                El e = new El();
                e.Id = id;
                e.Data = data;
                e.Len = (int)len;
                yield return e;
                p = data + (int)len;
            }
        }

        static double Float(byte[] b, int p, int n)
        {
            if (n == 4)
            {
                byte[] t = { b[p + 3], b[p + 2], b[p + 1], b[p] };
                return BitConverter.ToSingle(t, 0);
            }
            if (n == 8)
            {
                byte[] t = new byte[8];
                for (int i = 0; i < 8; i++) t[i] = b[p + 7 - i];
                return BitConverter.ToDouble(t, 0);
            }
            return -1;
        }

        async Task ProbeMkv(byte[] head)
        {
            Kind = "mkv";
            uint id;
            int il, sl;
            long sz;
            if (!ReadId(head, 0, head.Length, out id, out il) || id != IdEbml || !ReadSize(head, il, head.Length, out sz, out sl) || sz < 0)
                throw new NotSupportedException("bad EBML header");
            long p = il + sl + sz;
            if (p + 12 > head.Length || !ReadId(head, (int)p, head.Length, out id, out il) || id != IdSegment ||
                !ReadSize(head, (int)p + il, head.Length, out sz, out sl))
                throw new NotSupportedException("no segment");
            long seg = p + il + sl;

            long firstCluster = -1;
            List<long[]> seeks = new List<long[]>();      // {element id, absolute position}
            List<long[]> cues = new List<long[]>();       // {time in scale units, track, absolute cluster position}
            List<long[]> elements = new List<long[]>();   // {position, total length} of top-level elements seen
            HashSet<long> seen = new HashSet<long>();

            long pos = seg;
            for (int guard = 0; guard < 256 && pos < Size; guard++)
            {
                byte[] hb;
                int hp;
                if (pos + 16 <= head.Length)
                {
                    hb = head;
                    hp = (int)pos;
                }
                else
                {
                    hb = await reader.Read(pos, 16);
                    hp = 0;
                }
                if (!ReadId(hb, hp, hb.Length, out id, out il) || !ReadSize(hb, hp + il, hb.Length, out sz, out sl)) break;
                if (id == IdCluster)
                {
                    firstCluster = pos;
                    break;
                }
                if (sz < 0) break;
                long data = pos + il + sl;
                elements.Add(new long[] { pos, il + sl + sz });
                seen.Add(pos);
                if (id == IdSeekHead || id == IdInfo || id == IdTracks || id == IdCues)
                    ParseMkv(id, await Slice(head, data, sz), seg, seeks, cues);
                pos = data + sz;
            }

            // Elements stored elsewhere (usually the Cues, at the end), found through the SeekHead.
            for (int k = 0; k < seeks.Count && k < 64; k++)
            {
                uint sid = (uint)seeks[k][0];
                long spos = seeks[k][1];
                if (sid == IdCluster || spos <= 0 || spos >= Size || seen.Contains(spos)) continue;
                byte[] hb = await reader.Read(spos, 16);
                if (!ReadId(hb, 0, hb.Length, out id, out il) || id != sid || !ReadSize(hb, il, hb.Length, out sz, out sl) || sz < 0) continue;
                seen.Add(spos);
                elements.Add(new long[] { spos, il + sl + sz });
                bool want = sid == IdSeekHead || (sid == IdInfo && mkvDur < 0) || (sid == IdTracks && mkvVideo == 0) || (sid == IdCues && cues.Count == 0);
                if (want) ParseMkv(sid, await reader.Read(spos + il + sl, sz), seg, seeks, cues);
            }

            long headEnd = (firstCluster > 0 ? firstCluster : 2 * MiB) + 2 * MiB;
            Meta.Add(0, Math.Min(Size, headEnd));
            foreach (long[] e in elements) Meta.Add(e[0], Math.Min(Size, e[0] + Math.Min(e[1], 64 * MiB)));

            bool byVideo = mkvVideo != 0 && cues.Any(c => (ulong)c[1] == mkvVideo);
            foreach (long[] c in cues.Where(c => !byVideo || (ulong)c[1] == mkvVideo).OrderBy(c => c[0]))
                AddPoint(c[0] * mkvScale / 1e9, c[2]);
            Duration = mkvDur > 0 ? mkvDur * mkvScale / 1e9 : (times.Count > 0 ? times[times.Count - 1] : 0);
            Exact = times.Count >= 2;
        }

        void ParseMkv(uint id, byte[] b, long seg, List<long[]> seeks, List<long[]> cues)
        {
            if (id == IdSeekHead)
            {
                foreach (El s in Children(b, 0, b.Length))
                {
                    if (s.Id != 0x4DBB) continue;
                    long sid = -1, spos = -1;
                    foreach (El c in Children(b, s.Data, s.Data + s.Len))
                    {
                        if (c.Id == 0x53AB) sid = (long)BE(b, c.Data, c.Len);
                        else if (c.Id == 0x53AC) spos = (long)BE(b, c.Data, c.Len);
                    }
                    if (sid > 0 && spos >= 0) seeks.Add(new long[] { sid, seg + spos });
                }
            }
            else if (id == IdInfo)
            {
                foreach (El c in Children(b, 0, b.Length))
                {
                    if (c.Id == 0x2AD7B1)
                    {
                        double v = BE(b, c.Data, c.Len);
                        if (v > 0) mkvScale = v;
                    }
                    else if (c.Id == 0x4489) mkvDur = Float(b, c.Data, c.Len);
                }
            }
            else if (id == IdTracks)
            {
                foreach (El t in Children(b, 0, b.Length))
                {
                    if (t.Id != 0xAE) continue;
                    ulong num = 0, type = 0;
                    foreach (El c in Children(b, t.Data, t.Data + t.Len))
                    {
                        if (c.Id == 0xD7) num = BE(b, c.Data, c.Len);
                        else if (c.Id == 0x83) type = BE(b, c.Data, c.Len);
                    }
                    if (type == 1 && mkvVideo == 0) mkvVideo = num;
                }
            }
            else if (id == IdCues)
            {
                foreach (El cp in Children(b, 0, b.Length))
                {
                    if (cp.Id != 0xBB) continue;
                    long time = -1;
                    List<long[]> tps = new List<long[]>();
                    foreach (El c in Children(b, cp.Data, cp.Data + cp.Len))
                    {
                        if (c.Id == 0xB3) time = (long)BE(b, c.Data, c.Len);
                        else if (c.Id == 0xB7)
                        {
                            long track = 0, cl = -1;
                            foreach (El d in Children(b, c.Data, c.Data + c.Len))
                            {
                                if (d.Id == 0xF7) track = (long)BE(b, d.Data, d.Len);
                                else if (d.Id == 0xF1) cl = (long)BE(b, d.Data, d.Len);
                            }
                            if (cl >= 0) tps.Add(new long[] { track, cl });
                        }
                    }
                    if (time >= 0)
                        foreach (long[] tp in tps) cues.Add(new long[] { time, tp[0], seg + tp[1] });
                }
            }
        }

        // ------------------------------------------------------------------ MP4 / MOV

        static bool IsMp4Box(string t)
        {
            return t == "ftyp" || t == "moov" || t == "mdat" || t == "free" || t == "skip" || t == "wide" || t == "pdin";
        }

        struct Box
        {
            public string Type;
            public int Data;
            public int End;
        }

        static IEnumerable<Box> Boxes(byte[] b, int p, int end)
        {
            while (p + 8 <= end)
            {
                long len = (long)BE(b, p, 4);
                int hdr = 8;
                if (len == 1)
                {
                    if (p + 16 > end) yield break;
                    len = (long)BE(b, p + 8, 8);
                    hdr = 16;
                }
                else if (len == 0) len = end - p;
                if (len < hdr || p + len > end) yield break;
                Box x = new Box();
                x.Type = Encoding.ASCII.GetString(b, p + 4, 4);
                x.Data = p + hdr;
                x.End = (int)(p + len);
                yield return x;
                p += (int)len;
            }
        }

        static bool FindBox(byte[] b, int p, int end, string type, out Box found)
        {
            foreach (Box x in Boxes(b, p, end))
                if (x.Type == type)
                {
                    found = x;
                    return true;
                }
            found = new Box();
            return false;
        }

        class Track
        {
            public bool Video;
            public double Timescale;
            public long[] Offsets = new long[0];
            public long[] SttsCount = new long[0], SttsDelta = new long[0];
            public long[] StscFirst = new long[0], StscSpc = new long[0];
        }

        async Task ProbeMp4(byte[] head)
        {
            Kind = "mp4";
            long pos = 0, moovPos = -1, moovLen = 0;
            bool frag = false, sawMdat = false;
            for (int guard = 0; guard < 200 && pos + 8 <= Size; guard++)
            {
                byte[] hb = pos + 16 <= head.Length ? await Slice(head, pos, 16) : await reader.Read(pos, 16);
                if (hb.Length < 8) break;
                long len = (long)BE(hb, 0, 4);
                string type = Encoding.ASCII.GetString(hb, 4, 4);
                long hdr = 8;
                if (len == 1)
                {
                    if (hb.Length < 16) break;
                    len = (long)BE(hb, 8, 8);
                    hdr = 16;
                }
                else if (len == 0) len = Size - pos;
                if (len < hdr) break;
                if (type == "moov")
                {
                    moovPos = pos;
                    moovLen = len;
                }
                else if (type == "moof") frag = true;
                else if (type == "mdat") sawMdat = true;
                pos += len;
                if (moovPos >= 0 && (sawMdat || frag)) break;
            }
            if (moovPos < 0) throw new NotSupportedException("no moov");
            Meta.Add(0, Math.Min(Size, MiB));
            Meta.Add(moovPos, Math.Min(Size, moovPos + moovLen));
            byte[] moov = await Slice(head, moovPos, moovLen);
            int start = BE(moov, 0, 4) == 1 ? 16 : 8;

            double movieDur = 0;
            Box mvhd;
            if (FindBox(moov, start, moov.Length, "mvhd", out mvhd))
            {
                ulong ts, du;
                if (moov[mvhd.Data] == 1)
                {
                    ts = BE(moov, mvhd.Data + 20, 4);
                    du = BE(moov, mvhd.Data + 24, 8);
                }
                else
                {
                    ts = BE(moov, mvhd.Data + 12, 4);
                    du = BE(moov, mvhd.Data + 16, 4);
                }
                if (ts > 0) movieDur = (double)du / ts;
            }
            Duration = movieDur;

            Track best = null;
            foreach (Box trak in Boxes(moov, start, moov.Length))
            {
                if (trak.Type != "trak") continue;
                Track t = ParseTrak(moov, trak);
                if (t != null && t.Offsets.Length > 0 && (best == null || (t.Video && !best.Video))) best = t;
            }
            if (best == null || frag) return;

            long sample = 0, cur = 0, time = 0, left = best.SttsCount.Length > 0 ? best.SttsCount[0] : 0;
            int si = 0, ki = 0;
            for (int c = 0; c < best.Offsets.Length; c++)
            {
                while (cur < sample && si < best.SttsCount.Length)
                {
                    if (left <= 0)
                    {
                        si++;
                        if (si < best.SttsCount.Length) left = best.SttsCount[si];
                        continue;
                    }
                    long step = Math.Min(left, sample - cur);
                    time += step * best.SttsDelta[si];
                    cur += step;
                    left -= step;
                }
                while (ki + 1 < best.StscFirst.Length && best.StscFirst[ki + 1] <= c + 1) ki++;
                AddPoint(time / best.Timescale, best.Offsets[c]);
                sample += best.StscSpc.Length > 0 ? Math.Max(1, best.StscSpc[ki]) : 1;
            }
            Exact = times.Count >= 2;
            if (Duration <= 0 && times.Count > 0) Duration = times[times.Count - 1];
        }

        static Track ParseTrak(byte[] b, Box trak)
        {
            Box mdia, hdlr, mdhd, minf, stbl, x;
            if (!FindBox(b, trak.Data, trak.End, "mdia", out mdia)) return null;
            Track t = new Track();
            if (FindBox(b, mdia.Data, mdia.End, "hdlr", out hdlr)) t.Video = Encoding.ASCII.GetString(b, hdlr.Data + 8, 4) == "vide";
            if (!FindBox(b, mdia.Data, mdia.End, "mdhd", out mdhd)) return null;
            t.Timescale = b[mdhd.Data] == 1 ? BE(b, mdhd.Data + 20, 4) : BE(b, mdhd.Data + 12, 4);
            if (t.Timescale <= 0) return null;
            if (!FindBox(b, mdia.Data, mdia.End, "minf", out minf) || !FindBox(b, minf.Data, minf.End, "stbl", out stbl)) return null;

            if (FindBox(b, stbl.Data, stbl.End, "stts", out x))
            {
                int n = (int)Math.Min(BE(b, x.Data + 4, 4), (ulong)((x.End - x.Data - 8) / 8));
                t.SttsCount = new long[n];
                t.SttsDelta = new long[n];
                for (int i = 0; i < n; i++)
                {
                    t.SttsCount[i] = (long)BE(b, x.Data + 8 + i * 8, 4);
                    t.SttsDelta[i] = (long)BE(b, x.Data + 12 + i * 8, 4);
                }
            }
            if (FindBox(b, stbl.Data, stbl.End, "stsc", out x))
            {
                int n = (int)Math.Min(BE(b, x.Data + 4, 4), (ulong)((x.End - x.Data - 8) / 12));
                t.StscFirst = new long[n];
                t.StscSpc = new long[n];
                for (int i = 0; i < n; i++)
                {
                    t.StscFirst[i] = (long)BE(b, x.Data + 8 + i * 12, 4);
                    t.StscSpc[i] = (long)BE(b, x.Data + 12 + i * 12, 4);
                }
            }
            if (FindBox(b, stbl.Data, stbl.End, "stco", out x))
            {
                int n = (int)Math.Min(BE(b, x.Data + 4, 4), (ulong)((x.End - x.Data - 8) / 4));
                t.Offsets = new long[n];
                for (int i = 0; i < n; i++) t.Offsets[i] = (long)BE(b, x.Data + 8 + i * 4, 4);
            }
            else if (FindBox(b, stbl.Data, stbl.End, "co64", out x))
            {
                int n = (int)Math.Min(BE(b, x.Data + 4, 4), (ulong)((x.End - x.Data - 8) / 8));
                t.Offsets = new long[n];
                for (int i = 0; i < n; i++) t.Offsets[i] = (long)BE(b, x.Data + 8 + i * 8, 8);
            }
            return t;
        }

        // ------------------------------------------------------------------ MPEG-TS / M2TS

        int tsStride, tsPid = -1;
        double tsFirst;

        /// <summary>Finds three packets in a row (188-byte TS or 192-byte M2TS).</summary>
        static bool FindSync(byte[] b, int from, int strideHint, out int sync, out int stride)
        {
            int[] strides = strideHint > 0 ? new int[] { strideHint } : new int[] { 188, 192 };
            for (int s = from; s < b.Length && s < from + 65536; s++)
            {
                if (b[s] != 0x47) continue;
                foreach (int st in strides)
                    if (s + 3 * st < b.Length && b[s + st] == 0x47 && b[s + 2 * st] == 0x47 && b[s + 3 * st] == 0x47)
                    {
                        sync = s;
                        stride = st;
                        return true;
                    }
            }
            sync = -1;
            stride = 0;
            return false;
        }

        /// <summary>The first (or last) program clock reference in a buffer, in seconds.</summary>
        bool ScanPcr(byte[] b, bool last, out double pcr)
        {
            pcr = 0;
            bool found = false;
            int q, st;
            if (!FindSync(b, 0, tsStride, out q, out st)) return false;
            while (q + 12 <= b.Length)
            {
                if (b[q] != 0x47)
                {
                    if (!FindSync(b, q, tsStride, out q, out st)) break;
                    continue;
                }
                int pid = ((b[q + 1] & 0x1F) << 8) | b[q + 2];
                int afc = (b[q + 3] >> 4) & 3;
                if ((tsPid < 0 || pid == tsPid) && (afc & 2) != 0 && b[q + 4] > 0 && (b[q + 5] & 0x10) != 0)
                {
                    long bv = ((long)b[q + 6] << 25) | ((long)b[q + 7] << 17) | ((long)b[q + 8] << 9) | ((long)b[q + 9] << 1) | ((long)b[q + 10] >> 7);
                    if (tsPid < 0) tsPid = pid;
                    pcr = bv / 90000.0;
                    found = true;
                    if (!last) return true;
                }
                q += tsStride;
            }
            return found;
        }

        async Task ProbeTs(byte[] head, int stride)
        {
            Kind = "ts";
            tsStride = stride;
            double first, last;
            if (!ScanPcr(head, false, out first)) throw new NotSupportedException("no clock references");
            tsFirst = first;
            long tailAt = Math.Max(0, Size - 4 * MiB);
            byte[] tail = await reader.Read(tailAt, Size - tailAt);
            if (!ScanPcr(tail, true, out last)) throw new NotSupportedException("no clock references at the end");
            double d = last - first;
            if (d < 0) d += PcrWrap;
            Duration = d;
            Exact = true;
            Meta.Add(0, Math.Min(Size, 4 * MiB));
            Meta.Add(tailAt, Size);
        }

        /// <summary>Searches the remote file for the byte position of a playback time.</summary>
        async Task<long> TsFind(double target, bool forStart)
        {
            long lo = 0, hi = Size;
            double tlo = 0, thi = Duration;
            for (int i = 0; i < 24 && hi - lo > 4 * MiB; i++)
            {
                double frac = thi - tlo > 0.01 ? (target - tlo) / (thi - tlo) : 0.5;
                long span = hi - lo;
                long g = lo + (long)(frac * span);
                g = Math.Max(lo + span / 16, Math.Min(hi - span / 16, g));
                // Clock references come every 100 ms or so; at Blu-ray bitrates that can be over 1 MB apart.
                double pcr = 0;
                bool found = false;
                for (int k = 0; k < 4 && !found; k++)
                {
                    byte[] b = await reader.Read(g + k * MiB, MiB);
                    if (b.Length == 0) break;
                    found = ScanPcr(b, false, out pcr);
                }
                if (!found)
                {
                    Paths.Log("ts search: no clock reference near byte " + g);
                    break;
                }
                double t = pcr - tsFirst;
                if (t < -1) t += PcrWrap;
                if (t < tlo - 1 || t > thi + 1)
                {
                    Paths.Log("ts search: clock jumped near byte " + g + " (" + t.ToString("0.0") + " s, expected " + tlo.ToString("0.0") + "-" + thi.ToString("0.0") + ")");
                    break;
                }
                if (Math.Abs(t - target) < 1.0) return g;
                if (t < target)
                {
                    lo = g;
                    tlo = t;
                }
                else
                {
                    hi = g;
                    thi = t;
                }
            }
            return forStart ? lo : hi;
        }
    }

    /// <summary>
    /// aria2's .aria2 control file (format version 1). Pieces marked done here are
    /// never downloaded, which is how only part of a file gets fetched.
    /// </summary>
    public static class ControlFile
    {
        public const long PieceLength = 1L << 20;   // aria2 is started with --piece-length=1M

        static ulong Num(byte[] b, int p, int n, bool big)
        {
            ulong v = 0;
            for (int i = 0; i < n; i++) v = big ? (v << 8) | b[p + i] : v | ((ulong)b[p + i] << (8 * i));
            return v;
        }

        /// <summary>Byte ranges aria2 has recorded as done, or null when the file isn't usable.</summary>
        public static RangeSet ReadDone(string path, long size)
        {
            try
            {
                byte[] b = File.ReadAllBytes(path);
                if (b.Length < 34 || b[0] != 0 || b[1] > 1) return null;
                bool big = b[1] == 1;
                int p = 6;
                long ihl = (long)Num(b, p, 4, big);
                p += 4 + (int)ihl;
                long piece = (long)Num(b, p, 4, big);
                p += 4;
                long total = (long)Num(b, p, 8, big);
                p += 16;
                long bfl = (long)Num(b, p, 4, big);
                p += 4;
                if (total != size || piece <= 0 || p + bfl > b.Length) return null;
                long pieces = (total + piece - 1) / piece;
                if (bfl != (pieces + 7) / 8) return null;
                RangeSet r = new RangeSet();
                long run = -1;
                for (long i = 0; i <= pieces; i++)
                {
                    bool set = i < pieces && (b[p + (int)(i / 8)] & (0x80 >> (int)(i % 8))) != 0;
                    if (set && run < 0) run = i;
                    else if (!set && run >= 0)
                    {
                        r.Add(run * piece, Math.Min(total, i * piece));
                        run = -1;
                    }
                }
                return r;
            }
            catch
            {
                return null;
            }
        }

        static void Put(Stream s, long v, int n)
        {
            for (int i = n - 1; i >= 0; i--) s.WriteByte((byte)(v >> (8 * i)));
        }

        public static void Write(string path, long size, RangeSet done)
        {
            long pieces = (size + PieceLength - 1) / PieceLength;
            byte[] bits = new byte[(pieces + 7) / 8];
            foreach (long[] x in done.Items)
                for (long i = (x[0] + PieceLength - 1) / PieceLength; i < pieces; i++)
                {
                    if (Math.Min(size, (i + 1) * PieceLength) > x[1]) break;
                    bits[i / 8] |= (byte)(0x80 >> (int)(i % 8));
                }
            using (MemoryStream ms = new MemoryStream())
            {
                Put(ms, 1, 2);              // version
                Put(ms, 0, 4);              // extension flags
                Put(ms, 0, 4);              // info hash length (none for HTTP)
                Put(ms, PieceLength, 4);
                Put(ms, size, 8);
                Put(ms, 0, 8);              // upload length
                Put(ms, bits.Length, 4);
                ms.Write(bits, 0, bits.Length);
                Put(ms, 0, 4);              // pieces in flight
                string tmp = path + ".tmp";
                File.WriteAllBytes(tmp, ms.ToArray());
                if (File.Exists(path)) File.Delete(path);
                File.Move(tmp, path);
            }
        }
    }

    public static class PartFile
    {
        [DllImport("kernel32.dll", SetLastError = true)]
        static extern bool DeviceIoControl(SafeFileHandle h, uint code, IntPtr inBuf, int inSize, IntPtr outBuf, int outSize,
            out int returned, IntPtr overlapped);

        const uint FSCTL_SET_SPARSE = 0x000900C4;

        /// <summary>A full-length file whose unwritten parts take no disk space.</summary>
        public static void CreateSparse(string path, long size)
        {
            using (FileStream fs = new FileStream(path, FileMode.CreateNew, FileAccess.ReadWrite, FileShare.Read))
            {
                int ret;
                DeviceIoControl(fs.SafeFileHandle, FSCTL_SET_SPARSE, IntPtr.Zero, 0, IntPtr.Zero, 0, out ret, IntPtr.Zero);
                fs.SetLength(size);
            }
        }

        /// <summary>Downloads byte ranges straight into place in the file, 4 at a time.</summary>
        public static async Task Fetch(HttpClient http, string url, string path, RangeSet need)
        {
            const long chunk = 8L << 20;
            List<long[]> parts = new List<long[]>();
            foreach (long[] x in need.Items)
                for (long a = x[0]; a < x[1]; a += chunk) parts.Add(new long[] { a, Math.Min(x[1], a + chunk) });
            SemaphoreSlim gate = new SemaphoreSlim(4);
            List<Task> tasks = new List<Task>();
            foreach (long[] part in parts)
            {
                long[] p = part;
                tasks.Add(Task.Run(async () =>
                {
                    await gate.WaitAsync();
                    try { await FetchOne(http, url, path, p[0], p[1]); }
                    finally { gate.Release(); }
                }));
            }
            await Task.WhenAll(tasks);
        }

        static async Task FetchOne(HttpClient http, string url, string path, long a, long b)
        {
            for (int attempt = 1; ; attempt++)
            {
                try
                {
                    HttpRequestMessage req = new HttpRequestMessage(HttpMethod.Get, url);
                    req.Headers.Range = new RangeHeaderValue(a, b - 1);
                    using (HttpResponseMessage resp = await http.SendAsync(req, HttpCompletionOption.ResponseHeadersRead))
                    {
                        if ((int)resp.StatusCode != 206) throw new IOException("The server answered " + (int)resp.StatusCode + ".");
                        using (Stream s = await resp.Content.ReadAsStreamAsync())
                        using (FileStream fs = new FileStream(path, FileMode.Open, FileAccess.Write, FileShare.ReadWrite, 1 << 16, true))
                        {
                            fs.Position = a;
                            byte[] buf = new byte[1 << 16];
                            long left = b - a;
                            while (left > 0)
                            {
                                int n = await s.ReadAsync(buf, 0, (int)Math.Min(buf.Length, left));
                                if (n <= 0) throw new IOException("The connection closed early.");
                                await fs.WriteAsync(buf, 0, n);
                                left -= n;
                            }
                        }
                    }
                    return;
                }
                catch (Exception)
                {
                    if (attempt >= 3) throw;
                }
                await Task.Delay(1000 * attempt);
            }
        }
    }
}
