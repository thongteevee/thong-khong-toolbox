using System;
using System.IO;
using System.Text.Json;

namespace Roundtable.Desktop
{
    // Desktop-only settings, saved in %LOCALAPPDATA%\ThongKhongToolbox\Roundtable\desktop.json.
    public sealed class DesktopSettings
    {
        private static readonly JsonSerializerOptions Options = new JsonSerializerOptions
        {
            WriteIndented = true,
            PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
            PropertyNameCaseInsensitive = true,
        };

        // "tray" (hide the window, keep running) or "quit".
        public string CloseAction { get; set; } = "tray";
        public double? Left { get; set; }
        public double? Top { get; set; }
        public double? Width { get; set; }
        public double? Height { get; set; }
        public bool Maximized { get; set; }

        public static string FilePath => Path.Combine(MainWindow.Root, "desktop.json");

        // Missing or bad file -> defaults. Never deletes or rewrites the file here.
        public static DesktopSettings Load()
        {
            DesktopSettings? settings = null;
            try
            {
                if (File.Exists(FilePath))
                    settings = JsonSerializer.Deserialize<DesktopSettings>(File.ReadAllText(FilePath), Options);
            }
            catch (Exception ex) when (ex is IOException || ex is UnauthorizedAccessException
                                       || ex is JsonException || ex is NotSupportedException)
            {
                settings = null;
            }
            settings ??= new DesktopSettings();
            settings.CloseAction = settings.CloseAction == "quit" ? "quit" : "tray";
            return settings;
        }

        // Write to a new, uniquely named temp file, then swap it in. A failed save never crashes the app.
        public void Save()
        {
            string? tmp = null;
            try
            {
                Directory.CreateDirectory(MainWindow.Root);
                var path = FilePath + "." + Guid.NewGuid().ToString("N") + ".tmp";
                using (var stream = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                {
                    tmp = path; // created by this call, so it's ours to clean up
                    JsonSerializer.Serialize(stream, this, Options);
                }
                File.Move(tmp, FilePath, overwrite: true);
                tmp = null;
            }
            catch (Exception ex) when (ex is IOException || ex is UnauthorizedAccessException)
            {
                // Keep running with the in-memory settings.
            }
            finally
            {
                // Remove only the temp file this call created, if the move didn't happen.
                if (tmp != null)
                {
                    try { File.Delete(tmp); }
                    catch (Exception ex) when (ex is IOException || ex is UnauthorizedAccessException) { }
                }
            }
        }
    }

    // When Roundtable last asked GitHub for an update, in its own create-only stamp files next to desktop.json.
    // Kept apart from desktop.json so an update check can never rewrite the user's settings.
    internal static class UpdateCheckStamp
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

        // Older builds kept a single update-check.json; it is still read, never written.
        public static string LegacyFilePath => Path.Combine(MainWindow.Root, "update-check.json");
        private const string StampPrefix = "update-check-";
        // Only the newest few stamps are read, so start-up stays fast however many accumulate.
        private const int MaxStampsRead = 20;

        // Newest valid timestamp from the update-check-*.json stamps, falling back to the old update-check.json.
        // Missing or bad files -> null (a check is due). Never deletes, moves or rewrites any file.
        public static DateTimeOffset? Load()
        {
            DateTimeOffset? newest = ReadStamp(LegacyFilePath);
            try
            {
                if (Directory.Exists(MainWindow.Root))
                {
                    // Names start with fixed-width UTC ticks, so ordinal name order is write order.
                    var stamps = Directory.GetFiles(MainWindow.Root, StampPrefix + "*.json", SearchOption.TopDirectoryOnly);
                    Array.Sort(stamps, StringComparer.Ordinal);
                    var read = 0;
                    for (var i = stamps.Length - 1; i >= 0 && read < MaxStampsRead; i--)
                    {
                        if (!Path.GetFileName(stamps[i]).StartsWith(StampPrefix, StringComparison.Ordinal)) continue;
                        read++;
                        var when = ReadStamp(stamps[i]);
                        if (when != null && (newest == null || when > newest)) newest = when;
                    }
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

        // Records this check in a new, create-only file update-check-<utcticks>-<guid>.json. Never replaces,
        // rewrites or deletes an existing file. Never throws for disk trouble; returns false when the attempt
        // could not be recorded (the start-up check then skips GitHub).
        public static bool Save(DateTimeOffset when)
        {
            try
            {
                Directory.CreateDirectory(MainWindow.Root);
                var name = StampPrefix + DateTime.UtcNow.Ticks.ToString("D19", System.Globalization.CultureInfo.InvariantCulture)
                           + "-" + Guid.NewGuid().ToString("N") + ".json";
                var path = Path.Combine(MainWindow.Root, name);
                using var stream = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None);
                JsonSerializer.Serialize(stream, new Data { LastCheck = when }, Options);
                return true;
            }
            catch (Exception ex) when (ex is IOException || ex is UnauthorizedAccessException
                                       || ex is NotSupportedException || ex is JsonException)
            {
                return false;
            }
        }
    }
}
