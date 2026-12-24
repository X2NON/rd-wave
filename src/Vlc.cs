using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

namespace RdPlayer
{
    /// <summary>
    /// libVLC 3.x, loaded from the installed VLC (the same engine VLC itself uses, so anything VLC
    /// plays, the built-in player plays: HEVC/HDR, TrueHD, DTS, every subtitle format). Strings are
    /// passed as UTF-8 because libVLC expects UTF-8 on Windows, whatever the system code page.
    /// </summary>
    public static class LibVlc
    {
        const string L = "libvlc";
        const CallingConvention C = CallingConvention.Cdecl;

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern bool SetDllDirectory(string dir);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern IntPtr LoadLibrary(string path);

        [DllImport(L, CallingConvention = C)] public static extern IntPtr libvlc_new(int argc, IntPtr[] argv);
        [DllImport(L, CallingConvention = C)] public static extern void libvlc_release(IntPtr inst);
        [DllImport(L, CallingConvention = C)] public static extern IntPtr libvlc_errmsg();
        [DllImport(L, CallingConvention = C)] public static extern IntPtr libvlc_get_version();

        [DllImport(L, CallingConvention = C)] public static extern IntPtr libvlc_media_new_path(IntPtr inst, byte[] path);
        [DllImport(L, CallingConvention = C)] public static extern IntPtr libvlc_media_new_location(IntPtr inst, byte[] mrl);
        [DllImport(L, CallingConvention = C)] public static extern void libvlc_media_add_option(IntPtr md, byte[] option);
        [DllImport(L, CallingConvention = C)] public static extern void libvlc_media_release(IntPtr md);
        [DllImport(L, CallingConvention = C)] public static extern IntPtr libvlc_media_player_get_media(IntPtr mp);   // a reference: release it
        [DllImport(L, CallingConvention = C)] public static extern int libvlc_media_get_stats(IntPtr md, out Stats stats);
        [StructLayout(LayoutKind.Sequential)]
        public struct Stats
        {
            public int i_read_bytes; public float f_input_bitrate;
            public int i_demux_read_bytes; public float f_demux_bitrate; public int i_demux_corrupted, i_demux_discontinuity;
            public int i_decoded_video, i_decoded_audio;
            public int i_displayed_pictures, i_lost_pictures;
            public int i_played_abuffers, i_lost_abuffers;
            public int i_sent_packets, i_sent_bytes; public float f_send_bitrate;
        }
        [DllImport(L, CallingConvention = C)] public static extern int libvlc_media_parse_with_options(IntPtr md, int flags, int timeoutMs);
        [DllImport(L, CallingConvention = C)] public static extern int libvlc_media_get_parsed_status(IntPtr md);
        [DllImport(L, CallingConvention = C)] public static extern long libvlc_media_get_duration(IntPtr md);

        [DllImport(L, CallingConvention = C)] public static extern IntPtr libvlc_media_player_new_from_media(IntPtr md);
        [DllImport(L, CallingConvention = C)] public static extern void libvlc_media_player_release(IntPtr mp);
        [DllImport(L, CallingConvention = C)] public static extern void libvlc_media_player_set_hwnd(IntPtr mp, IntPtr hwnd);
        [DllImport(L, CallingConvention = C)] public static extern int libvlc_media_player_play(IntPtr mp);
        [DllImport(L, CallingConvention = C)] public static extern void libvlc_media_player_set_pause(IntPtr mp, int pause);
        [DllImport(L, CallingConvention = C)] public static extern void libvlc_media_player_stop(IntPtr mp);
        [DllImport(L, CallingConvention = C)] public static extern long libvlc_media_player_get_time(IntPtr mp);
        [DllImport(L, CallingConvention = C)] public static extern void libvlc_media_player_set_time(IntPtr mp, long ms);
        [DllImport(L, CallingConvention = C)] public static extern long libvlc_media_player_get_length(IntPtr mp);
        [DllImport(L, CallingConvention = C)] public static extern int libvlc_media_player_get_state(IntPtr mp);
        [DllImport(L, CallingConvention = C)] public static extern int libvlc_media_player_is_seekable(IntPtr mp);
        [DllImport(L, CallingConvention = C)] public static extern int libvlc_media_player_set_rate(IntPtr mp, float rate);
        [DllImport(L, CallingConvention = C)] public static extern float libvlc_media_player_get_rate(IntPtr mp);

        [DllImport(L, CallingConvention = C)] public static extern long libvlc_audio_get_delay(IntPtr mp);
        [DllImport(L, CallingConvention = C)] public static extern int libvlc_audio_set_delay(IntPtr mp, long microseconds);
        [DllImport(L, CallingConvention = C)] public static extern uint libvlc_media_tracks_get(IntPtr md, out IntPtr tracks);
        [DllImport(L, CallingConvention = C)] public static extern void libvlc_media_tracks_release(IntPtr tracks, uint count);
        [DllImport(L, CallingConvention = C)] public static extern int libvlc_audio_get_volume(IntPtr mp);
        [DllImport(L, CallingConvention = C)] public static extern int libvlc_audio_set_volume(IntPtr mp, int volume);
        [DllImport(L, CallingConvention = C)] public static extern int libvlc_audio_get_mute(IntPtr mp);
        [DllImport(L, CallingConvention = C)] public static extern void libvlc_audio_set_mute(IntPtr mp, int mute);
        [DllImport(L, CallingConvention = C)] public static extern int libvlc_audio_get_track(IntPtr mp);
        [DllImport(L, CallingConvention = C)] public static extern int libvlc_audio_set_track(IntPtr mp, int id);
        [DllImport(L, CallingConvention = C)] public static extern IntPtr libvlc_audio_get_track_description(IntPtr mp);
        [DllImport(L, CallingConvention = C)] public static extern int libvlc_video_get_spu(IntPtr mp);
        [DllImport(L, CallingConvention = C)] public static extern int libvlc_video_set_spu(IntPtr mp, int id);
        [DllImport(L, CallingConvention = C)] public static extern IntPtr libvlc_video_get_spu_description(IntPtr mp);
        [DllImport(L, CallingConvention = C)] public static extern long libvlc_video_get_spu_delay(IntPtr mp);
        [DllImport(L, CallingConvention = C)] public static extern int libvlc_video_set_spu_delay(IntPtr mp, long microseconds);
        [DllImport(L, CallingConvention = C)] public static extern void libvlc_track_description_list_release(IntPtr list);
        [DllImport(L, CallingConvention = C)] public static extern void libvlc_video_set_mouse_input(IntPtr mp, uint on);
        [DllImport(L, CallingConvention = C)] public static extern void libvlc_video_set_key_input(IntPtr mp, uint on);
        [DllImport(L, CallingConvention = C)] public static extern void libvlc_video_set_aspect_ratio(IntPtr mp, byte[] ratio);
        [DllImport(L, CallingConvention = C)] public static extern void libvlc_video_set_crop_geometry(IntPtr mp, byte[] geometry);
        /// <summary>Adds a subtitle (type 0) or audio (1) file to the playing video; select: switch to it.</summary>
        [DllImport(L, CallingConvention = C)] public static extern int libvlc_media_player_add_slave(IntPtr mp, int type, byte[] uri, [MarshalAs(UnmanagedType.I1)] bool select);
        [DllImport(L, CallingConvention = C)] public static extern int libvlc_video_take_snapshot(IntPtr mp, uint num, byte[] path, uint width, uint height);
        [DllImport(L, CallingConvention = C)] public static extern int libvlc_video_get_size(IntPtr mp, uint num, out uint px, out uint py);

        [StructLayout(LayoutKind.Sequential)]
        struct TrackDescription
        {
            public int Id;
            public IntPtr Name;
            public IntPtr Next;
        }

        public static string Dir;
        public static string Error;
        static bool loaded;
        static IntPtr instance;

        /// <summary>Loads libvlc.dll from a VLC folder. False (with Error set) when it can't be used from this process.</summary>
        public static bool Load(string vlcDir)
        {
            if (loaded) return true;
            try
            {
                string dll = Path.Combine(vlcDir ?? "", "libvlc.dll");
                if (!File.Exists(dll)) { Error = "VLC's libvlc.dll wasn't found."; return false; }
                bool is64 = Is64Bit(dll);
                if (is64 != (IntPtr.Size == 8)) { Error = "The installed VLC is " + (is64 ? "64" : "32") + "-bit and RD Wave is " + (IntPtr.Size * 8) + "-bit."; return false; }
                SetDllDirectory(vlcDir);
                if (LoadLibrary(dll) == IntPtr.Zero) { Error = "libvlc.dll couldn't be loaded (error " + Marshal.GetLastWin32Error() + ")."; return false; }
                Dir = vlcDir;
                loaded = true;
                return true;
            }
            catch (Exception ex)
            {
                Error = ex.Message;
                return false;
            }
        }

        static bool Is64Bit(string dll)
        {
            using (FileStream fs = File.OpenRead(dll))
            using (BinaryReader br = new BinaryReader(fs))
            {
                fs.Position = 0x3C;
                int pe = br.ReadInt32();
                fs.Position = pe + 4;
                return br.ReadUInt16() == 0x8664;
            }
        }

        static string[] styleArgs;

        /// <summary>How subtitles look (VLC's text renderer reads it only when it starts): a change starts a new libVLC
        /// for the next video. A video still playing keeps the old one, which goes once that video's player is released.</summary>
        public static void SetSubStyle(string json)
        {
            string[] a = SubStyleArgs.From(json);
            if (styleArgs != null && string.Join(" ", a) == string.Join(" ", styleArgs)) return;
            bool had = styleArgs != null;
            styleArgs = a;
            if (had && instance != IntPtr.Zero)
            {
                libvlc_release(instance);
                instance = IntPtr.Zero;
                Paths.Log("subtitle style changed: VLC starts afresh for the next video");
            }
        }

        /// <summary>One libVLC instance for the whole app (a new one after the subtitle style changes).</summary>
        public static IntPtr Instance
        {
            get
            {
                if (instance != IntPtr.Zero) return instance;
                if (styleArgs == null) { PlayerPrefs.Load(); styleArgs = SubStyleArgs.From(PlayerPrefs.SubStyle); }
                List<string> list = new List<string>
                {
                    "--no-video-title-show", "--no-osd", "--no-snapshot-preview",   // (its counters stay on: the player watches them for a picture that stops, see Player.Watch)
                    "--file-caching=1500", "--network-caching=5000", "--avcodec-hw=any", "--no-lua",
                    // a room's catch-up speeds (0.94x / 1.06x) keep the pitch, and with a longer crossfade and a wider
                    // search than VLC's defaults (0.2 / 14 ms), voices and music don't warble while it does
                    "--audio-time-stretch", "--scaletempo-overlap=0.5", "--scaletempo-search=30"
                };
                string logTo = Paths.TestMode ? Environment.GetEnvironmentVariable("RDPLAYER_VLC_LOG") : null;
                if (!string.IsNullOrEmpty(logTo)) list.AddRange(new string[] { "--verbose=2", "--file-logging", "--logfile=" + logTo, "--log-verbose=2" });
                else list.Add("--quiet");
                if (Paths.TestMode) list.Add("--no-audio");   // test copies stay silent
                list.AddRange(styleArgs);
                string[] args = list.ToArray();
                IntPtr[] argv = new IntPtr[args.Length];
                try
                {
                    for (int i = 0; i < args.Length; i++)
                    {
                        byte[] b = U8(args[i]);
                        argv[i] = Marshal.AllocHGlobal(b.Length);
                        Marshal.Copy(b, 0, argv[i], b.Length);
                    }
                    instance = libvlc_new(args.Length, argv);
                }
                finally
                {
                    foreach (IntPtr p in argv) if (p != IntPtr.Zero) Marshal.FreeHGlobal(p);
                }
                if (instance == IntPtr.Zero) throw new Exception("libVLC didn't start: " + (FromU8(libvlc_errmsg()) ?? "unknown error"));
                Paths.Log("libVLC " + FromU8(libvlc_get_version()) + " started from " + Dir);
                return instance;
            }
        }

        public static byte[] U8(string s)
        {
            return Encoding.UTF8.GetBytes((s ?? "") + "\0");
        }

        public static string FromU8(IntPtr p)
        {
            if (p == IntPtr.Zero) return null;
            int n = 0;
            while (Marshal.ReadByte(p, n) != 0) n++;
            byte[] b = new byte[n];
            Marshal.Copy(p, b, 0, n);
            return Encoding.UTF8.GetString(b);
        }

        /// <summary>Reads and frees a libVLC track list: (id, name) pairs; id -1 is "off".</summary>
        public static List<KeyValuePair<int, string>> Tracks(IntPtr list)
        {
            List<KeyValuePair<int, string>> r = new List<KeyValuePair<int, string>>();
            IntPtr p = list;
            while (p != IntPtr.Zero)
            {
                TrackDescription d = (TrackDescription)Marshal.PtrToStructure(p, typeof(TrackDescription));
                r.Add(new KeyValuePair<int, string>(d.Id, FromU8(d.Name) ?? ("Track " + d.Id)));
                p = d.Next;
            }
            if (list != IntPtr.Zero) libvlc_track_description_list_release(list);
            return r;
        }

        [DllImport(L, CallingConvention = C)] static extern int libvlc_media_player_get_full_chapter_descriptions(IntPtr mp, int title, out IntPtr chapters);
        [DllImport(L, CallingConvention = C)] static extern void libvlc_chapter_descriptions_release(IntPtr chapters, uint count);

        /// <summary>The file's chapters as (start s, end s, name); empty when it has none.</summary>
        public static List<Tuple<double, double, string>> Chapters(IntPtr mp)
        {
            List<Tuple<double, double, string>> r = new List<Tuple<double, double, string>>();
            IntPtr arr;
            int n = libvlc_media_player_get_full_chapter_descriptions(mp, -1, out arr);
            if (n <= 0 || arr == IntPtr.Zero) return r;
            try
            {
                for (int i = 0; i < n; i++)
                {
                    // libvlc_chapter_description_t { int64 i_time_offset; int64 i_duration; char *psz_name; } (ms)
                    IntPtr c = Marshal.ReadIntPtr(arr, i * IntPtr.Size);
                    if (c == IntPtr.Zero) continue;
                    long off = Marshal.ReadInt64(c, 0), dur = Marshal.ReadInt64(c, 8);
                    r.Add(Tuple.Create(off / 1000.0, (off + dur) / 1000.0, FromU8(Marshal.ReadIntPtr(c, 16)) ?? ""));
                }
            }
            finally { libvlc_chapter_descriptions_release(arr, (uint)n); }
            return r;
        }
    }

    /// <summary>One file or stream being played into a window.</summary>
    public class VlcPlayback : IDisposable
    {
        public IntPtr Mp;

        public VlcPlayback(string target, double startSec, double stopSec, bool startPaused = false)
        {
            IntPtr inst = LibVlc.Instance;
            bool url = target.StartsWith("http://", StringComparison.OrdinalIgnoreCase) || target.StartsWith("https://", StringComparison.OrdinalIgnoreCase);
            IntPtr md = url ? LibVlc.libvlc_media_new_location(inst, LibVlc.U8(target)) : LibVlc.libvlc_media_new_path(inst, LibVlc.U8(target));
            if (md == IntPtr.Zero) throw new Exception("VLC couldn't open that file.");
            if (startSec >= 1) LibVlc.libvlc_media_add_option(md, LibVlc.U8(":start-time=" + Math.Floor(startSec).ToString(System.Globalization.CultureInfo.InvariantCulture)));
            if (stopSec >= 1) LibVlc.libvlc_media_add_option(md, LibVlc.U8(":stop-time=" + Math.Ceiling(stopSec).ToString(System.Globalization.CultureInfo.InvariantCulture)));
            if (startPaused) LibVlc.libvlc_media_add_option(md, LibVlc.U8(":start-paused"));
            Mp = LibVlc.libvlc_media_player_new_from_media(md);
            LibVlc.libvlc_media_release(md);
            if (Mp == IntPtr.Zero) throw new Exception("VLC couldn't create a player.");
            // The window's own controls handle the mouse and keyboard, not VLC.
            LibVlc.libvlc_video_set_mouse_input(Mp, 0);
            LibVlc.libvlc_video_set_key_input(Mp, 0);
        }

        public void Dispose()
        {
            if (Mp == IntPtr.Zero) return;
            IntPtr mp = Mp;
            Mp = IntPtr.Zero;
            LibVlc.libvlc_media_player_stop(mp);
            LibVlc.libvlc_media_player_release(mp);
        }

        // libVLC states
        public const int Opening = 1, Buffering = 2, Playing = 3, Paused = 4, Stopped = 5, Ended = 6, Error = 7;
    }
}
