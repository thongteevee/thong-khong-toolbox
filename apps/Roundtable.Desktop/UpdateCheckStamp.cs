using System;
using System.Collections.Concurrent;
using System.IO;
using System.Text.Json;

namespace Roundtable.Desktop
{
    // When Roundtable last asked GitHub for an update, in one update-check.json next to desktop.json.
    // Kept apart from desktop.json so an update check can never rewrite the user's settings.
    public static class UpdateCheckStamp
    {
        private sealed class Data
        {
            public DateTimeOffset? LastCheck { get; set; }
        }

        private static readonly JsonSerializerOptions Options = new JsonSerializerOptions
        {
            PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
            PropertyNameCaseInsensitive = true,
        };

        public const string FileName = "update-check.json";
        // Earlier builds wrote one update-check-<ticks>-<guid>.json per check. They are read (once per folder
        // per run) for the newest time, and never written, moved or deleted.
        private const string StampPrefix = "update-check-";
        // Only the newest few old stamps are read, so start-up stays fast however many accumulated.
        private const int MaxStampsRead = 20;
        private static readonly ConcurrentDictionary<string, DateTimeOffset?> OldStampCache =
            new ConcurrentDictionary<string, DateTimeOffset?>(StringComparer.OrdinalIgnoreCase);

        // Newest valid time from update-check.json and the old per-check stamps. Times later than now
        // (the clock was moved back) are ignored, so they can't outrank a real check. Missing or bad
        // files -> null (a check is due). Never deletes, moves or rewrites any file.
        public static DateTimeOffset? Load(string folder, DateTimeOffset now)
        {
            var current = ReadStamp(Path.Combine(folder, FileName));
            var old = OldStampCache.GetOrAdd(Path.GetFullPath(folder), ReadOldStamps);
            DateTimeOffset? newest = null;
            foreach (var when in new[] { current, old })
            {
                if (when != null && when <= now && (newest == null || when > newest)) newest = when;
            }
            return newest;
        }

        // Newest time from the old update-check-*.json files, read once per folder.
        private static DateTimeOffset? ReadOldStamps(string folder)
        {
            DateTimeOffset? newest = null;
            try
            {
                if (!Directory.Exists(folder)) return null;
                // Names start with fixed-width UTC ticks, so ordinal name order is write order.
                var stamps = Directory.GetFiles(folder, StampPrefix + "*.json", SearchOption.TopDirectoryOnly);
                Array.Sort(stamps, StringComparer.Ordinal);
                var read = 0;
                for (var i = stamps.Length - 1; i >= 0 && read < MaxStampsRead; i--)
                {
                    if (!Path.GetFileName(stamps[i]).StartsWith(StampPrefix, StringComparison.Ordinal)) continue;
                    read++;
                    var when = ReadStamp(stamps[i]);
                    // A future-dated old stamp is skipped here, before it can hide an older valid one.
                    if (when != null && when <= DateTimeOffset.Now && (newest == null || when > newest)) newest = when;
                }
            }
            catch (Exception ex) when (ex is IOException || ex is UnauthorizedAccessException)
            {
                // Keep whatever was read so far.
            }
            return newest;
        }

        private static DateTimeOffset? ReadStamp(string path)
        {
            try
            {
                if (!File.Exists(path)) return null;
                var info = new FileInfo(path);
                if (info.Length > 4096) return null; // not one of ours
                return JsonSerializer.Deserialize<Data>(File.ReadAllText(path), Options)?.LastCheck;
            }
            catch (Exception ex) when (ex is IOException || ex is UnauthorizedAccessException
                                       || ex is JsonException || ex is NotSupportedException)
            {
                return null;
            }
        }

        // Records this check in update-check.json: writes a new, uniquely named temp file, then swaps it in
        // over update-check.json. Old update-check-*.json stamps are left alone. Never throws for disk
        // trouble; returns false when the attempt could not be recorded (the start-up check then skips GitHub).
        public static bool Save(string folder, DateTimeOffset when)
        {
            string? tmp = null;
            try
            {
                Directory.CreateDirectory(folder);
                var target = Path.Combine(folder, FileName);
                var path = target + "." + Guid.NewGuid().ToString("N") + ".tmp";
                using (var stream = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                {
                    tmp = path; // created by this call, so it's ours to clean up
                    JsonSerializer.Serialize(stream, new Data { LastCheck = when }, Options);
                }
                File.Move(tmp, target, overwrite: true);
                tmp = null;
                return true;
            }
            catch (Exception ex) when (ex is IOException || ex is UnauthorizedAccessException
                                       || ex is NotSupportedException || ex is JsonException)
            {
                return false;
            }
            finally
            {
                // Remove only the temp file this call created, if the swap didn't happen.
                if (tmp != null)
                {
                    try { File.Delete(tmp); }
                    catch (Exception ex) when (ex is IOException || ex is UnauthorizedAccessException) { }
                }
            }
        }
    }
}
