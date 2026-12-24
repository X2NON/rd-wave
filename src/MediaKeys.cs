using System;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.WindowsRuntime;
using Windows.Media;

namespace RdPlayer
{
    /// <summary>
    /// The media buttons (keyboard, headset, the buttons in Windows' own volume panel). Windows gives them to whichever
    /// program registered with its media controls and played last, whatever window is in front; a program that only
    /// listens for the keys never sees them once another one (a browser, a music app) has registered. The player
    /// registers while it's open and lets go when it closes. Callbacks come on the window's thread.
    /// </summary>
    static class MediaKeys
    {
        [ComImport, Guid("ddb0472d-c911-4a1f-86d9-dc3d71a95f5a"), InterfaceType(ComInterfaceType.InterfaceIsIInspectable)]
        interface ISmtcInterop
        {
            [return: MarshalAs(UnmanagedType.IInspectable)]
            object GetForWindow(IntPtr window, [In] ref Guid iid);
        }

        static Action<string> onPress;
        static object held;      // the window's media controls: made once, kept for the next video
        static System.Windows.Threading.Dispatcher ui;
        static string state;

        /// <summary>From now on the buttons go to press: "play", "pause", "next", "prev", "stop", "fwd", "back".</summary>
        public static void Start(IntPtr window, string title, string sub, bool next, Action<string> press)
        {
            // A test copy stays out of Windows' media controls: it would show up there beside the user's own music and
            // take their play/pause key (and their key would pause the test).
            if (Paths.TestMode && Environment.GetEnvironmentVariable("RDPLAYER_TEST_MEDIAKEYS") != "1") return;
            try { Open(window, title, sub, next, press); }
            catch (Exception ex) { onPress = null; Paths.Log("media buttons: " + ex.Message); }
        }

        /// <summary>"playing", "paused" or "closed": Windows sends the buttons to what's playing, and turns the one button into play or pause.</summary>
        public static void State(string s)
        {
            if (held == null || onPress == null || s == state) return;
            state = s;
            try { Tell(s); } catch (Exception ex) { Paths.Log("media buttons: " + ex.Message); }
        }

        public static void Stop()
        {
            if (held == null || onPress == null) return;
            onPress = null;
            state = null;
            try { Shut(); } catch (Exception ex) { Paths.Log("media buttons: " + ex.Message); }
        }

        // Windows' types only inside these, so a Windows without them fails in the try above, not when the player opens
        [MethodImpl(MethodImplOptions.NoInlining)]
        static void Open(IntPtr window, string title, string sub, bool next, Action<string> press)
        {
            SystemMediaTransportControls c = held as SystemMediaTransportControls;
            if (c == null)
            {
                ISmtcInterop f = (ISmtcInterop)WindowsRuntimeMarshal.GetActivationFactory(typeof(SystemMediaTransportControls));
                Guid iid = new Guid("99fa3ff4-1742-42a6-902e-087d41f965ec");
                c = (SystemMediaTransportControls)f.GetForWindow(window, ref iid);
                ui = System.Windows.Threading.Dispatcher.CurrentDispatcher;
                c.ButtonPressed += Pressed;
                held = c;
            }
            onPress = press;
            state = null;
            c.IsPlayEnabled = c.IsPauseEnabled = c.IsStopEnabled = c.IsPreviousEnabled = c.IsFastForwardEnabled = c.IsRewindEnabled = true;
            c.IsNextEnabled = next;
            c.IsEnabled = true;
            SystemMediaTransportControlsDisplayUpdater d = c.DisplayUpdater;
            d.ClearAll();
            d.Type = MediaPlaybackType.Video;
            d.VideoProperties.Title = title ?? "";
            d.VideoProperties.Subtitle = sub ?? "";
            d.Update();
        }

        [MethodImpl(MethodImplOptions.NoInlining)]
        static void Tell(string s)
        {
            ((SystemMediaTransportControls)held).PlaybackStatus = s == "playing" ? MediaPlaybackStatus.Playing : s == "paused" ? MediaPlaybackStatus.Paused : MediaPlaybackStatus.Closed;
        }

        [MethodImpl(MethodImplOptions.NoInlining)]
        static void Shut()
        {
            SystemMediaTransportControls c = (SystemMediaTransportControls)held;
            c.PlaybackStatus = MediaPlaybackStatus.Closed;
            c.DisplayUpdater.ClearAll();
            c.DisplayUpdater.Update();
            c.IsEnabled = false;
        }

        static void Pressed(SystemMediaTransportControls c, SystemMediaTransportControlsButtonPressedEventArgs e)
        {
            string b;
            switch (e.Button)
            {
                case SystemMediaTransportControlsButton.Play: b = "play"; break;
                case SystemMediaTransportControlsButton.Pause: b = "pause"; break;
                case SystemMediaTransportControlsButton.Next: b = "next"; break;
                case SystemMediaTransportControlsButton.Previous: b = "prev"; break;
                case SystemMediaTransportControlsButton.Stop: b = "stop"; break;
                case SystemMediaTransportControlsButton.FastForward: b = "fwd"; break;
                case SystemMediaTransportControlsButton.Rewind: b = "back"; break;
                default: return;
            }
            ui.BeginInvoke(new Action(() => { Action<string> p = onPress; if (p != null) p(b); }));
        }
    }
}
