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
}
