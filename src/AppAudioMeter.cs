using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;

namespace RdPlayer
{
    /// <summary>Lets the waves behind the app move with what RD Wave plays (room music, the theme, voices).
    /// Windows' level meter for each program says when RD Wave itself is making sound (RD Wave and the page's
    /// WebView2 processes); only then is the sound going to that speaker or headset listened to, for its shape
    /// (bass, middle, treble), scaled to RD Wave's share of it. Nothing is kept: about 30 times a second four
    /// numbers go to the page, in dB. (Windows can also hand over one program's sound alone, "process loopback",
    /// but with some audio software installed that comes back silent.)</summary>
    sealed class AppAudioMeter
    {
        readonly Action<double[]> onBands;
        Thread thread;
        volatile int gen;   // each start gets a number; a listener whose number is no longer current stops

        public AppAudioMeter(Action<double[]> onBands) { this.onBands = onBands; }

        public bool Running { get { return thread != null; } }

        public void Start()
        {
            if (thread != null) return;
            int my = ++gen;
            thread = new Thread(() => Run(my)) { IsBackground = true, Name = "waves: listening", Priority = ThreadPriority.BelowNormal };
            thread.SetApartmentState(ApartmentState.MTA);
            thread.Start();
        }

        public void Stop()
        {
            gen++;
            thread = null;
        }

        // ------------------------------------------------------------------ Windows' audio, through COM

        [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumerator { }

        [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IMMDeviceEnumerator
        {
            void EnumAudioEndpoints(int flow, int stateMask, out IMMDeviceCollection devices);
            void GetDefaultAudioEndpoint(int flow, int role, out IMMDevice device);
        }

        [ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IMMDeviceCollection
        {
            void GetCount(out int n);
            void Item(int i, out IMMDevice device);
        }

        [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IMMDevice
        {
            void Activate([MarshalAs(UnmanagedType.LPStruct)] Guid iid, int clsCtx, IntPtr p, [MarshalAs(UnmanagedType.IUnknown)] out object o);
            void OpenPropertyStore(int access, out IntPtr store);
            void GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
        }

        [ComImport, Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IAudioSessionManager2
        {
            void GetAudioSessionControl(IntPtr guid, int flags, out IntPtr control);
            void GetSimpleAudioVolume(IntPtr guid, int flags, out IntPtr volume);
            void GetSessionEnumerator(out IAudioSessionEnumerator e);
        }

        [ComImport, Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IAudioSessionEnumerator
        {
            void GetCount(out int n);
            void GetSession(int i, [MarshalAs(UnmanagedType.IUnknown)] out object session);
        }

        [ComImport, Guid("bfb7ff88-7239-4fc9-8fa2-07c950be9c6d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IAudioSessionControl2
        {
            [PreserveSig] int GetState(out int state);
            [PreserveSig] int GetDisplayName(out IntPtr a);
            [PreserveSig] int SetDisplayName(IntPtr a, IntPtr b);
            [PreserveSig] int GetIconPath(out IntPtr a);
            [PreserveSig] int SetIconPath(IntPtr a, IntPtr b);
            [PreserveSig] int GetGroupingParam(out Guid g);
            [PreserveSig] int SetGroupingParam(IntPtr a, IntPtr b);
            [PreserveSig] int RegisterAudioSessionNotification(IntPtr a);
            [PreserveSig] int UnregisterAudioSessionNotification(IntPtr a);
            [PreserveSig] int GetSessionIdentifier(out IntPtr a);
            [PreserveSig] int GetSessionInstanceIdentifier(out IntPtr a);
            [PreserveSig] int GetProcessId(out int pid);
        }

        [ComImport, Guid("C02216F6-8C67-4B5B-9D00-D008E73E0064"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IAudioMeterInformation
        {
            [PreserveSig] int GetPeakValue(out float peak);
        }

        [ComImport, Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IAudioClient
        {
            void Initialize(int shareMode, int flags, long bufferDuration, long periodicity, IntPtr format, IntPtr session);
            void GetBufferSize(out int frames);
            void GetStreamLatency(out long latency);
            void GetCurrentPadding(out int frames);
            [PreserveSig] int IsFormatSupported(int shareMode, IntPtr format, IntPtr closest);
            void GetMixFormat(out IntPtr format);
            void GetDevicePeriod(out long def, out long min);
            void Start();
            void Stop();
            void Reset();
            void SetEventHandle(IntPtr handle);
            void GetService([MarshalAs(UnmanagedType.LPStruct)] Guid riid, [MarshalAs(UnmanagedType.IUnknown)] out object service);
        }

        [ComImport, Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IAudioCaptureClient
        {
            [PreserveSig] int GetBuffer(out IntPtr data, out int frames, out int flags, out long devicePosition, out long qpcPosition);
            void ReleaseBuffer(int frames);
            void GetNextPacketSize(out int frames);
        }

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        struct ProcessEntry
        {
            public int Size, Usage, Pid;
            public IntPtr HeapId;
            public int ModuleId, Threads, ParentPid, PriClassBase, Flags;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string Exe;
        }
        [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr CreateToolhelp32Snapshot(int flags, int pid);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Process32FirstW(IntPtr snap, ref ProcessEntry e);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Process32NextW(IntPtr snap, ref ProcessEntry e);
        [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);

        /// <summary>RD Wave and every program it started (the page's WebView2 processes), and theirs.</summary>
        static HashSet<int> OurProcesses()
        {
            HashSet<int> mine = new HashSet<int> { Process.GetCurrentProcess().Id };
            IntPtr snap = CreateToolhelp32Snapshot(2, 0);
            if (snap == IntPtr.Zero || snap == new IntPtr(-1)) return mine;
            try
            {
                List<KeyValuePair<int, int>> all = new List<KeyValuePair<int, int>>();
                ProcessEntry e = new ProcessEntry { Size = Marshal.SizeOf(typeof(ProcessEntry)) };
                for (bool ok = Process32FirstW(snap, ref e); ok; ok = Process32NextW(snap, ref e)) all.Add(new KeyValuePair<int, int>(e.Pid, e.ParentPid));
                for (bool grew = true; grew; )
                {
                    grew = false;
                    foreach (KeyValuePair<int, int> p in all) if (!mine.Contains(p.Key) && mine.Contains(p.Value) && p.Key != 0) { mine.Add(p.Key); grew = true; }
                }
            }
            finally { CloseHandle(snap); }
            return mine;
        }

        sealed class Ours { public IMMDevice Device; public string DeviceId; public IAudioMeterInformation Meter; }

        /// <summary>RD Wave's own sound sessions, on each speaker or headset.</summary>
        static List<Ours> FindOurs(IMMDeviceEnumerator en)
        {
            List<Ours> r = new List<Ours>();
            HashSet<int> mine = OurProcesses();
            IMMDeviceCollection col;
            en.EnumAudioEndpoints(0 /* render */, 1 /* active */, out col);
            int n;
            col.GetCount(out n);
            for (int i = 0; i < n; i++)
            {
                try
                {
                    IMMDevice d;
                    col.Item(i, out d);
                    string id;
                    d.GetId(out id);
                    object o;
                    d.Activate(typeof(IAudioSessionManager2).GUID, 23, IntPtr.Zero, out o);
                    IAudioSessionEnumerator se;
                    ((IAudioSessionManager2)o).GetSessionEnumerator(out se);
                    int m;
                    se.GetCount(out m);
                    for (int k = 0; k < m; k++)
                    {
                        object s;
                        se.GetSession(k, out s);
                        int pid;
                        if (((IAudioSessionControl2)s).GetProcessId(out pid) < 0 || !mine.Contains(pid)) continue;
                        r.Add(new Ours { Device = d, DeviceId = id, Meter = (IAudioMeterInformation)s });
                    }
                }
                catch { /* that device is busy or gone */ }
            }
            return r;
        }

        // ------------------------------------------------------------------ listening

        const int N = 1024;

        void Run(int my)
        {
            Capture cap = null;
            try
            {
                IMMDeviceEnumerator en = (IMMDeviceEnumerator)new MMDeviceEnumerator();
                List<Ours> ours = new List<Ours>();
                Stopwatch sw = Stopwatch.StartNew();
                long found = -10000, lastSound = -10000, lastSend = 0;
                bool quietSent = true, said = false;
                while (gen == my)
                {
                    long now = sw.ElapsedMilliseconds;
                    if (now - found > 2500) { found = now; ours = FindOurs(en); }
                    // how loud RD Wave is right now, and where
                    float peak = 0;
                    Ours loudest = null;
                    foreach (Ours o in ours)
                    {
                        float v;
                        if (o.Meter.GetPeakValue(out v) >= 0 && v > peak) { peak = v; loudest = o; }
                    }
                    if (peak > .0005f) lastSound = now;
                    if (now - lastSound > 700)
                    {
                        if (cap != null) { cap.Dispose(); cap = null; }   // RD Wave is quiet: nothing listened to
                        if (!quietSent) { quietSent = true; onBands(new double[] { -100, -100, -100, -100 }); }
                        Thread.Sleep(90);
                        continue;
                    }
                    if (loudest != null && (cap == null || cap.DeviceId != loudest.DeviceId))
                    {
                        if (cap != null) cap.Dispose();
                        cap = null;
                        try { cap = new Capture(loudest.Device, loudest.DeviceId); }
                        catch (Exception e) { Paths.Log("waves: can't listen to that speaker: " + e.Message); Thread.Sleep(2000); continue; }
                        if (!said) { said = true; Paths.Log("waves: moving with RD Wave's sound"); }
                    }
                    if (cap == null) { Thread.Sleep(30); continue; }
                    cap.Read();
                    if (now - lastSend >= 15)   // about 60 times a second, so a beat shows within a frame
                    {
                        lastSend = now;
                        quietSent = false;
                        double[] b = Bands(cap.Ring, cap.At, cap.Rate, cap.Prev);
                        // RD Wave's share of what that speaker plays (other programs may be playing too)
                        float all = cap.Peak();
                        double share = all > peak && all > 0 ? 20 * Math.Log10(Math.Max(.05, peak / all)) : 0;
                        for (int i = 0; i < 4; i++) b[i] = Math.Round(b[i] + share, 1);   // (the rises are relative: unchanged)
                        onBands(b);
                    }
                    Thread.Sleep(4);
                }
            }
            catch (Exception e) { Paths.Log("waves: can't hear the music here, so they move on their own: " + e.Message); }
            finally
            {
                if (cap != null) cap.Dispose();
                if (gen == my) thread = null;
            }
        }

        /// <summary>What one speaker or headset is playing (Windows' loopback), as a ring of the last N samples.</summary>
        sealed class Capture : IDisposable
        {
            public readonly string DeviceId;
            public readonly float[] Ring = new float[N];
            public readonly double[] Prev = new double[N / 2];
            public int At, Rate;
            readonly IAudioClient client;
            readonly IAudioCaptureClient cap;
            readonly IAudioMeterInformation meter;
            readonly int channels, bits;
            float[] fbuf = new float[0];
            short[] sbuf = new short[0];

            public Capture(IMMDevice d, string id)
            {
                DeviceId = id;
                object o;
                d.Activate(typeof(IAudioClient).GUID, 23, IntPtr.Zero, out o);
                client = (IAudioClient)o;
                IntPtr fmt;
                client.GetMixFormat(out fmt);
                channels = Marshal.ReadInt16(fmt, 2);
                Rate = Marshal.ReadInt32(fmt, 4);
                bits = Marshal.ReadInt16(fmt, 14);
                try { client.Initialize(0, 0x00020000 /* loopback */, 1000000, 0, fmt, IntPtr.Zero); }
                finally { Marshal.FreeCoTaskMem(fmt); }
                object svc;
                client.GetService(typeof(IAudioCaptureClient).GUID, out svc);
                cap = (IAudioCaptureClient)svc;
                d.Activate(typeof(IAudioMeterInformation).GUID, 23, IntPtr.Zero, out o);
                meter = (IAudioMeterInformation)o;
                client.Start();
            }

            public float Peak() { float v; return meter.GetPeakValue(out v) >= 0 ? v : 0; }

            public void Read()
            {
                int packet;
                cap.GetNextPacketSize(out packet);
                while (packet > 0)
                {
                    IntPtr data; int frames, flags; long dp, qp;
                    if (cap.GetBuffer(out data, out frames, out flags, out dp, out qp) < 0) return;
                    bool silent = (flags & 2) != 0 || data == IntPtr.Zero;
                    int n = frames * channels;
                    if (!silent && bits == 32) { if (fbuf.Length < n) fbuf = new float[n]; Marshal.Copy(data, fbuf, 0, n); }
                    else if (!silent && bits == 16) { if (sbuf.Length < n) sbuf = new short[n]; Marshal.Copy(data, sbuf, 0, n); }
                    for (int i = 0; i < frames; i++)
                    {
                        float v = 0;
                        if (!silent)
                        {
                            for (int c = 0; c < Math.Min(2, channels); c++) v += bits == 32 ? fbuf[i * channels + c] : bits == 16 ? sbuf[i * channels + c] / 32768f : 0;
                            v /= Math.Min(2, channels);
                        }
                        Ring[At] = v;
                        At = (At + 1) % N;
                    }
                    cap.ReleaseBuffer(frames);
                    cap.GetNextPacketSize(out packet);
                }
            }

            public void Dispose()
            {
                try { client.Stop(); } catch { }
                try { Marshal.ReleaseComObject(cap); Marshal.ReleaseComObject(client); Marshal.ReleaseComObject(meter); } catch { }
            }
        }

        // the four bands' edges, in Hz
        static readonly double[] Edges = { 30, 160, 600, 3000, 12000 };

        /// <summary>The four bands in dB, then how much the low end (40–250 Hz: kick drums) and the middle
        /// (250–5000 Hz: snares, claps) rose since the last look, bin by bin, in dB: that's where beats show.</summary>
        internal static double[] Bands(float[] ring, int at, int rate, double[] prev)
        {
            double[] re = new double[N], im = new double[N];
            for (int i = 0; i < N; i++)
            {
                double w = .5 - .5 * Math.Cos(2 * Math.PI * i / (N - 1));   // Hann
                re[i] = ring[(at + i) % N] * w;
            }
            Fft(re, im);
            double[] r = new double[6];
            double bin = (double)rate / N;
            // onsets: the rise of each bin's level since the last look
            int l0 = Math.Max(1, (int)(40 / bin)), l1 = (int)(250 / bin), m1 = Math.Min(N / 2 - 1, (int)(5000 / bin));
            double low = 0, mid = 0;
            for (int k = l0; k <= m1; k++)
            {
                double db = Math.Max(-80, 20 * Math.Log10(Math.Sqrt(re[k] * re[k] + im[k] * im[k]) * 4 / N + 1e-9));
                double rise = db - prev[k];
                prev[k] = db;
                if (rise <= 0) continue;
                if (k <= l1) low += rise; else mid += rise;
            }
            r[4] = Math.Round(low / Math.Max(1, l1 - l0 + 1), 2);
            r[5] = Math.Round(mid / Math.Max(1, m1 - l1), 2);
            for (int b = 0; b < 4; b++)
            {
                int lo = Math.Max(1, (int)(Edges[b] / bin)), hi = Math.Min(N / 2 - 1, (int)(Edges[b + 1] / bin));
                double sum = 0;
                for (int k = lo; k <= hi; k++) sum += re[k] * re[k] + im[k] * im[k];
                double amp = Math.Sqrt(sum / Math.Max(1, hi - lo + 1)) * 4 / N;   // a full sine in the band ≈ 1
                r[b] = Math.Round(20 * Math.Log10(amp + 1e-9), 1);
            }
            return r;
        }

        static void Fft(double[] re, double[] im)
        {
            int n = re.Length;
            for (int i = 1, j = 0; i < n; i++)
            {
                int bit = n >> 1;
                for (; (j & bit) != 0; bit >>= 1) j ^= bit;
                j ^= bit;
                if (i < j) { double t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
            }
            for (int len = 2; len <= n; len <<= 1)
            {
                double ang = -2 * Math.PI / len, wr = Math.Cos(ang), wi = Math.Sin(ang);
                for (int i = 0; i < n; i += len)
                {
                    double cr = 1, ci = 0;
                    for (int k = 0; k < len / 2; k++)
                    {
                        int a = i + k, b = a + len / 2;
                        double xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr;
                        re[b] = re[a] - xr; im[b] = im[a] - xi;
                        re[a] += xr; im[a] += xi;
                        double nr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = nr;
                    }
                }
            }
        }
    }
}
