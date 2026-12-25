using System;
using System.Collections.Generic;
using System.Threading.Tasks;

namespace RdPlayer
{
    // The player when a stream's connection goes, at the start or half way: it says so, keeps asking, and carries on
    // from the same place by itself once the video answers again.
    public partial class Player
    {
        const int AwayMinutes = 15;        // after this long it waits for Play: nobody wants a film starting by itself at night

        bool away;                         // the connection is gone and it is being asked for
        bool awayBusy, awayHeld;           // asking right now; stopped asking until Play is pressed
        long awayAt;                       // where to carry on
        bool awayStuck, awayMoved;         // VLC still has the video open, frozen; jumped elsewhere meanwhile
        bool cutHere;                      // it stopped at this same place each time: the copy itself ends there
        bool neverOn;                      // the server answers each time, and still it never gets going
        int seenPics = -1;                 // the last sign of life: pictures decoded, and where it was
        long seenAt = -1;
        DateTime seenLife, awayBack;       // ... and when; when the server answered again
        int awayTries, awayReturns;        // asked so far; came back without anything playing since
        DateTime awaySince, awayNext, backAt;
        long settleAt;                     // carrying on: the jump to there is on its way
        DateTime settleUntil;
        int keptAudio = int.MinValue, keptSubs = int.MinValue, keepTicks;

        static readonly int[] AwayWaits = { 2, 3, 4, 5, 8, 10, 15 };

        /// <summary>Where the video is, or will carry on: while the connection is gone VLC itself says 0.</summary>
        long PlaceMs()
        {
            if (vlc == null) return 0;
            if (away) return awayAt;
            if (restartAt > 0) return restartAt;
            if (settleAt > 0) return settleAt;
            int st = LibVlc.libvlc_media_player_get_state(vlc.Mp);
            if (st == VlcPlayback.Ended) return ReallyEnded() ? length : lastPos;
            if (st == VlcPlayback.Error && started) return lastPos;
            return Math.Max(0, LibVlc.libvlc_media_player_get_time(vlc.Mp));
        }

        /// <summary>True until a video that carries on has arrived at its place (its first moments are the file's start).</summary>
        bool Settling(long t)
        {
            if (settleAt <= 0) return false;
            if (t < settleAt - 15000 && DateTime.Now < settleUntil) return true;
            settleAt = 0;
            return false;
        }

        /// <summary>Every tick: has the stream gone, or come back for good?</summary>
        void CheckAway(int st, long t)
        {
            if (req.Room || closed || shortEnd) return;
            bool life = pics > 0 ? pics != seenPics : t != seenAt;
            if (life || userPaused || seenLife == default(DateTime)) { seenPics = pics; seenAt = t; seenLife = DateTime.Now; }
            if (away)
            {
                if (!awayStuck) return;
                if (st == VlcPlayback.Error || st == VlcPlayback.Ended) { awayStuck = false; return; }
                if (!life || Relay.TroubleWith(req.Target) != null) return;
                // it got going again without being opened afresh
                away = awayStuck = false;
                Paths.Log("player: the connection is back after " + (int)(DateTime.Now - awaySince).TotalSeconds + " s, and the video carried on");
                if (awayMoved) LibVlc.libvlc_media_player_set_time(vlc.Mp, awayAt);
                return;
            }
            bool stuck = st != VlcPlayback.Error && st != VlcPlayback.Ended && st != VlcPlayback.Stopped && !buffering && !life
                && (DateTime.Now - seenLife).TotalSeconds > 2.5 && Relay.TroubleWith(req.Target) != null;
            if (!stuck && st == VlcPlayback.Playing && t > 0 && settleAt <= 0 && restartAt <= 0)
            {
                if (awayReturns > 0 && (DateTime.Now - backAt).TotalSeconds > 25) { awayReturns = 0; awayTries = 0; }
                KeepTracks();
                return;
            }
            if (!stuck && st != VlcPlayback.Error && st != VlcPlayback.Ended) return;
            Relay.Trouble f = Relay.TroubleWith(req.Target);
            // VLC plays out what it had fetched first, so the end can come after the connection is back: early is early
            bool quiet = f == null;   // nothing went wrong on the way: once more, and then it is the copy
            if (f == null && st == VlcPlayback.Ended && started && length > 0 && Relay.Knows(req.Target)) f = new Relay.Trouble { Passing = true };
            if (f == null || (st == VlcPlayback.Ended && (ReallyEnded() || (req.StopSec > 0 && lastPos >= (req.StopSec - 30) * 1000)))) return;
            long at = restartAt > 0 ? restartAt : settleAt > 0 ? settleAt : !started ? 0 : stuck ? Math.Max(0, t) : lastPos;
            // The server answers, it plays, and it stops at the same place again and again: this copy ends there.
            cutHere = started && at > 0 && Math.Abs(at - awayAt) < 5000 && (quiet ? awayReturns >= 1 : awayReturns >= 3 && restartAt <= 0 && settleAt <= 0);
            neverOn = !cutHere && awayReturns >= 5 && Math.Abs(at - awayAt) < 5000;
            away = true;
            awayHeld = cutHere || neverOn;
            awayMoved = false;
            awayStuck = stuck;
            awayBack = default(DateTime);
            awayAt = at;
            restartAt = settleAt = 0;
            brokeAt = -1;
            autoAt = default(DateTime);
            if (awayReturns == 0) awaySince = DateTime.Now;
            awayNext = DateTime.Now.AddSeconds(awayReturns == 0 ? 1 : AwayWaits[Math.Min(awayReturns, AwayWaits.Length - 1)]);
            if (awayHeld) Paths.Log("player: stopped at " + Fmt.Clock(at / 1000.0) + " " + (awayReturns + 1) + " times: " + (cutHere ? "this copy stops here" : "it never gets going"));
            else Paths.Log("player: the connection to the video is gone at " + Fmt.Clock(awayAt / 1000.0) + (f.Code > 0 ? " (the server answered " + f.Code + ")" : "") + (f.Passing ? "; trying again by itself" : ""));
        }

        void AwayTick()
        {
            Relay.Trouble f = Relay.TroubleWith(req.Target);
            if (!awayBusy && !awayHeld && f != null)
            {
                bool asleep = sleepAt != default(DateTime) && sleepAt <= DateTime.Now;
                if (asleep) sleepAt = default(DateTime);
                if (!f.Passing || asleep || (DateTime.Now - awaySince).TotalMinutes >= AwayMinutes)
                {
                    awayHeld = true;
                    Paths.Log("player: stopped trying: " + (!f.Passing ? "the link is gone (" + f.Code + ")" : asleep ? "the sleep timer" : AwayMinutes + " minutes"));
                }
            }
            if (awayHeld)
                Status(cutHere ? "This copy stops here. Go back and pick another source." : neverOn ? "It keeps breaking off here. Press play to try again, or pick another source." : f != null && !f.Passing ? "This link doesn't work any more. Go back and pick another source." : AwayWho(f) + " Press play to try again.", false);
            else
                Status(AwayWho(f) + (started || awayAt > 0 ? " It carries on by itself when " : " It starts by itself when ") + (f != null && f.Code > 0 ? "it answers." : "the connection is back."), true);
            if (awayBack != default(DateTime))
            {
                // the server answers: a video VLC still has open gets a moment to go on by itself
                if (!awayStuck || awayMoved || (DateTime.Now - awayBack).TotalSeconds > 4) ComeBack();
                return;
            }
            if (awayBusy || awayHeld || DateTime.Now < awayNext) return;
            awayBusy = true;
            awayTries++;
            string target = req.Target;
            Task.Run(() => Relay.Again(target)).ContinueWith(t => stage.Dispatcher.BeginInvoke(new Action(() =>
            {
                awayBusy = false;
                if (closed || !away || vlc == null) return;
                if (t.Status == TaskStatus.RanToCompletion && t.Result) { awayBack = DateTime.Now; return; }
                awayNext = DateTime.Now.AddSeconds(AwayWaits[Math.Min(awayTries, AwayWaits.Length) - 1]);
            })));
        }

        static string AwayWho(Relay.Trouble f)
        {
            return f != null && f.Who != null ? f.Who + " can't be reached." : f != null && f.Code > 0 ? "The video's server is busy." : "The connection dropped.";
        }

        /// <summary>Play, while it waits: asks at once.</summary>
        void AwayNow()
        {
            Relay.Trouble f = Relay.TroubleWith(req.Target);
            if (awayHeld) { awaySince = DateTime.Now; awayReturns = 0; if (f != null) f.Passing = true; }
            awayHeld = cutHere = neverOn = false;
            awayTries = 0;
            awayNext = DateTime.Now;
            awayBack = default(DateTime);
            Flash(GPlay);
            Update();
        }

        void ComeBack()
        {
            away = awayStuck = false;
            awayReturns++;
            seenLife = default(DateTime);
            backAt = DateTime.Now;
            restartAt = awayAt;
            userPaused = false;
            buffering = false;
            keepTicks = 60;
            audioDelayApplied = false;
            Did("the connection came back");
            Paths.Log("player: the connection is back after " + (int)(DateTime.Now - awaySince).TotalSeconds + " s (" + awayTries + (awayTries == 1 ? " try)" : " tries)"));
            LibVlc.libvlc_media_player_stop(vlc.Mp);
            LibVlc.libvlc_media_player_play(vlc.Mp);
        }

        /// <summary>Opened afresh, VLC picks its own sound and subtitles: the ones that were on are put back.</summary>
        void KeepTracks()
        {
            int a = CurrentTrack(false), s = CurrentTrack(true);
            if (keepTicks <= 0) { keptAudio = a; keptSubs = s; return; }
            keepTicks--;
            if (keptAudio != int.MinValue && a != keptAudio && TrackList(false).Exists(x => x.Key == keptAudio)) LibVlc.libvlc_audio_set_track(vlc.Mp, keptAudio);
            if (keptSubs != int.MinValue && s != keptSubs && (keptSubs < 0 || TrackList(true).Exists(x => x.Key == keptSubs))) LibVlc.libvlc_video_set_spu(vlc.Mp, keptSubs);
        }
    }
}
