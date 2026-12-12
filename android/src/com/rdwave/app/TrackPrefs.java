package com.rdwave.app;

import android.content.Context;
import android.content.SharedPreferences;

import org.videolan.libvlc.MediaPlayer;

import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * What you chose in the player, carried over to every video after it and kept across launches: subtitles on or
 * off and which language, and the audio (dub) language. Tracks are matched by language, so "English subtitles"
 * follows you from one file to the next even though each file numbers and names its tracks its own way.
 * (The same rules as the PC app's player.)
 */
final class TrackPrefs {
    static Boolean subsOn;              // null: never chosen, the file decides
    static String subLang, subName, audioLang, audioName;
    static boolean loaded;

    static synchronized void load(Context c) {
        if (loaded) return;
        loaded = true;
        SharedPreferences p = c.getSharedPreferences("tracks", Context.MODE_PRIVATE);
        if (p.contains("subsOn")) subsOn = p.getBoolean("subsOn", false);
        subLang = p.getString("subLang", null);
        subName = p.getString("subName", null);
        audioLang = p.getString("audioLang", null);
        audioName = p.getString("audioName", null);
    }

    static synchronized void save(Context c) {
        SharedPreferences.Editor e = c.getSharedPreferences("tracks", Context.MODE_PRIVATE).edit();
        if (subsOn != null) e.putBoolean("subsOn", subsOn);
        e.putString("subLang", subLang).putString("subName", subName).putString("audioLang", audioLang).putString("audioName", audioName).apply();
    }

    static final String[][] LANGUAGES = {
        { "english", "en", "eng" }, { "japanese", "ja", "jpn", "jap" }, { "spanish", "es", "spa", "esp", "español", "espanol", "castellano" },
        { "french", "fr", "fre", "fra", "français", "francais" }, { "german", "de", "ger", "deu", "deutsch" }, { "italian", "it", "ita", "italiano" },
        { "portuguese", "pt", "por", "português", "portugues", "brazilian" }, { "russian", "ru", "rus" },
        { "chinese", "zh", "chi", "zho", "mandarin", "中文" }, { "cantonese", "yue" }, { "korean", "ko", "kor" },
        { "arabic", "ar", "ara" }, { "hindi", "hi", "hin" }, { "turkish", "tr", "tur" }, { "polish", "pl", "pol" },
        { "dutch", "nl", "dut", "nld" }, { "swedish", "sv", "swe" }, { "norwegian", "no", "nor", "nob", "nb" },
        { "danish", "da", "dan" }, { "finnish", "fi", "fin" }, { "greek", "el", "gre", "ell" }, { "hebrew", "he", "heb" },
        { "thai", "th", "tha" }, { "vietnamese", "vi", "vie" }, { "indonesian", "id", "ind" }, { "malay", "ms", "may", "msa" },
        { "czech", "cs", "cze", "ces" }, { "hungarian", "hu", "hun" }, { "romanian", "ro", "rum", "ron" },
        { "ukrainian", "uk", "ukr" }, { "persian", "fa", "per", "fas", "farsi" }, { "tagalog", "tl", "tgl", "filipino", "fil" }
    };

    static final Pattern BRACKET = Pattern.compile("\\[([^\\]]+)\\]\\s*$");

    static boolean word(String s, String w) {
        return s != null && Pattern.compile("(^|[^\\p{L}])" + Pattern.quote(w) + "($|[^\\p{L}])", Pattern.CASE_INSENSITIVE | Pattern.UNICODE_CASE).matcher(s).find();
    }

    /** The language of a track as libVLC describes it ("Track 2 - [Japanese]", "English SDH - [English]", "eng"),
        as one lower-case English name; null when it doesn't say. */
    static String lang(String desc) {
        if (desc == null || desc.isEmpty()) return null;
        Matcher m = BRACKET.matcher(desc);
        String[] tries = m.find() ? new String[] { m.group(1), desc } : new String[] { desc };
        for (String t : tries) {
            String s = t.trim().toLowerCase(Locale.ROOT);
            for (String[] l : LANGUAGES) for (String n : l) if (s.equals(n)) return l[0];
            for (String[] l : LANGUAGES) for (String n : l) if (n.length() > 3 && word(s, n)) return l[0];
        }
        m.reset();
        return m.find() ? m.group(1).trim().toLowerCase(Locale.ROOT) : null;
    }

    static boolean forced(String s) { return word(s, "forced") || word(s, "signs") || word(s, "songs"); }
    static boolean sdh(String s) { return word(s, "sdh") || word(s, "cc") || word(s, "hearing impaired"); }

    /** The track in this file that best matches the one picked before: same language first, then the same kind
        (full vs forced/signs-only, plain vs SDH), then the same name. -2 when none matches. */
    static int best(MediaPlayer.TrackDescription[] tracks, String lang, String name) {
        int best = -2, bestScore = 0;
        if (tracks == null) return best;
        for (MediaPlayer.TrackDescription t : tracks) {
            if (t.id < 0) continue;
            int score;
            if (lang != null) { if (!lang.equals(lang(t.name))) continue; score = 10; }
            else if (name != null && name.equals(t.name)) score = 10;
            else continue;
            if (name != null) {
                if (forced(t.name) == forced(name)) score += 4;
                if (sdh(t.name) == sdh(name)) score += 2;
                if (name.equals(t.name)) score += 1;
            }
            if (score > bestScore) { bestScore = score; best = t.id; }
        }
        return best;
    }
}
