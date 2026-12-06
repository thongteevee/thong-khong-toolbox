using System;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text.Json;

namespace Roundtable.Desktop
{
    // A newer Roundtable release on GitHub: its version, tag, notes and the two files the updater needs.
    // SumsUrl is null when the release has no SHA256SUMS.txt: it is still shown, but can never be installed.
    public sealed record UpdateRelease(Version Version, string Tag, string Notes, string SetupUrl, string? SumsUrl)
    {
        public bool CanVerify => SumsUrl != null;
    }

    // Pure helpers for the updater: version compare, the daily check, release picking and the SHA-256 check.
    // No WPF, WinForms or app types here: the test project compiles this file on its own.
    public static class UpdateMath
    {
        public const string SetupName = "RoundtableSetup.exe";
        public const string SumsName = "SHA256SUMS.txt";
        public const string DownloadPrefix = "https://github.com/thongteevee/thong-khong-toolbox/releases/download/";
        private const int MaxNotes = 4000;

        // "1.2.3" or "v1.2.3": exactly three numeric parts, nothing else.
        public static bool TryParseVersion(string? text, out Version version)
        {
            version = new Version(0, 0, 0);
            if (string.IsNullOrEmpty(text)) return false;
            var s = text[0] == 'v' ? text.Substring(1) : text;
            var parts = s.Split('.');
            if (parts.Length != 3) return false;
            var numbers = new int[3];
            for (var i = 0; i < 3; i++)
            {
                var p = parts[i];
                if (p.Length == 0 || !p.All(c => c >= '0' && c <= '9')) return false;
                if (!int.TryParse(p, System.Globalization.NumberStyles.None, System.Globalization.CultureInfo.InvariantCulture, out numbers[i])) return false;
            }
            version = new Version(numbers[0], numbers[1], numbers[2]);
            return true;
        }

        public static Version Normalize(Version v) => new Version(v.Major, v.Minor, Math.Max(v.Build, 0));

        public static bool IsNewer(Version latest, Version current) => Normalize(latest) > Normalize(current);

        // Due when never checked, a day or more ago, or "in the future" (the clock moved back).
        public static bool IsCheckDue(DateTimeOffset? lastCheck, DateTimeOffset now)
        {
            if (lastCheck is not DateTimeOffset last) return true;
            return last > now || now - last >= TimeSpan.FromHours(24);
        }

        // The lowercase hash SHA256SUMS.txt gives for fileName, or null when it is missing, duplicated or malformed.
        public static string? ExpectedHash(string? sums, string fileName)
        {
            if (string.IsNullOrEmpty(sums) || string.IsNullOrEmpty(fileName)) return null;
            string? found = null;
            var count = 0;
            foreach (var raw in sums.Split(new[] { '\r', '\n' }, StringSplitOptions.RemoveEmptyEntries))
            {
                var line = raw.Trim();
                if (line.Length == 0) continue;
                var gap = 0;
                while (gap < line.Length && !char.IsWhiteSpace(line[gap])) gap++;
                if (gap == line.Length) continue;
                var name = line.Substring(gap).TrimStart();
                if (name.StartsWith("*", StringComparison.Ordinal)) name = name.Substring(1);
                if (!string.Equals(name, fileName, StringComparison.Ordinal)) continue;
                count++;
                found = line.Substring(0, gap);
            }
            if (count != 1 || found == null || found.Length != 64 || !found.All(IsHex)) return null;
            return found.ToLowerInvariant();
        }

        private static bool IsHex(char c) => (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F');

        public static string Sha256Hex(Stream stream)
        {
            using var sha = SHA256.Create();
            return Convert.ToHexString(sha.ComputeHash(stream)).ToLowerInvariant();
        }

        // True only when SHA256SUMS.txt has exactly one valid line for fileName and the file's hash equals it.
        public static bool HashMatches(Stream file, string? sums, string fileName)
        {
            var expected = ExpectedHash(sums, fileName);
            if (expected == null) return false;
            var actual = Sha256Hex(file);
            return CryptographicOperations.FixedTimeEquals(Convert.FromHexString(actual), Convert.FromHexString(expected));
        }

        // The newest published, non-prerelease release that carries RoundtableSetup.exe under its own GitHub
        // download URL. SumsUrl is its SHA256SUMS.txt from the same place, or null when the release has none
        // (the updater then shows it but refuses to install it). Null when there is none or the JSON is bad.
        public static UpdateRelease? PickLatest(string releasesJson)
        {
            if (string.IsNullOrWhiteSpace(releasesJson)) return null;
            try
            {
                using var doc = JsonDocument.Parse(releasesJson);
                if (doc.RootElement.ValueKind != JsonValueKind.Array) return null;
                UpdateRelease? best = null;
                foreach (var release in doc.RootElement.EnumerateArray())
                {
                    if (release.ValueKind != JsonValueKind.Object) continue;
                    if (IsTrue(release, "draft") || IsTrue(release, "prerelease")) continue;
                    var tag = Text(release, "tag_name");
                    if (tag == null || !TryParseVersion(tag, out var version)) continue;
                    if (!release.TryGetProperty("assets", out var assets) || assets.ValueKind != JsonValueKind.Array) continue;

                    string? setupUrl = null, sumsUrl = null;
                    foreach (var asset in assets.EnumerateArray())
                    {
                        if (asset.ValueKind != JsonValueKind.Object) continue;
                        var name = Text(asset, "name");
                        var url = Text(asset, "browser_download_url");
                        // The URL must name the very same file: an asset called SHA256SUMS.txt that points to
                        // another file in the release is ignored.
                        if (name == SetupName && setupUrl == null && IsAssetUrl(url, tag, SetupName)) setupUrl = url;
                        else if (name == SumsName && sumsUrl == null && IsAssetUrl(url, tag, SumsName)) sumsUrl = url;
                    }
                    if (setupUrl == null) continue;
                    if (best != null && version <= best.Version) continue;

                    var notes = (Text(release, "body") ?? "").Trim();
                    if (notes.Length > MaxNotes) notes = notes.Substring(0, MaxNotes);
                    best = new UpdateRelease(version, tag, notes, setupUrl, sumsUrl);
                }
                return best;
            }
            catch (JsonException) { return null; }
            catch (InvalidOperationException) { return null; }
        }

        // True only for an https URL under this release's own download folder, both as written and after the URL
        // is normalized the way HttpClient will send it, so "/../" or encoded dots cannot point somewhere else.
        public static bool IsDownloadUrl(string? url, string tag)
        {
            if (url == null || !TryParseVersion(tag, out _)) return false;
            var prefix = DownloadPrefix + tag + "/";
            if (!url.StartsWith(prefix, StringComparison.Ordinal)) return false;
            var rest = url.Substring(prefix.Length);
            if (rest.Length == 0 || rest.IndexOfAny(new[] { '/', '\\', '%', '?', '#' }) >= 0 || rest == "." || rest == "..") return false;
            return Uri.TryCreate(url, UriKind.Absolute, out var u) && u.Scheme == Uri.UriSchemeHttps
                   && string.Equals(u.AbsoluteUri, url, StringComparison.Ordinal);
        }

        // True only when url is exactly DownloadPrefix + tag + "/" + fileName (and passes IsDownloadUrl).
        public static bool IsAssetUrl(string? url, string tag, string fileName)
        {
            if (url == null || string.IsNullOrEmpty(fileName) || !IsDownloadUrl(url, tag)) return false;
            return string.Equals(url, DownloadPrefix + tag + "/" + fileName, StringComparison.Ordinal);
        }

        public const string ApiOrigin = "https://api.github.com";
        public const string ReleasesPath = "/repos/thongteevee/thong-khong-toolbox/releases";

        // True only for a page of this repo's release list on api.github.com, with an optional query string:
        // either /repos/thongteevee/thong-khong-toolbox/releases or GitHub's numeric form /repositories/<id>/releases
        // (GitHub may send that in rel="next"). repositoryId gets the numeric id, or null for the named form.
        // When knownRepositoryId is set, a numeric URL must carry exactly that id, so paging can't drift to another repo.
        public static bool IsReleasesPageUrl(string? url, string? knownRepositoryId, out string? repositoryId)
        {
            repositoryId = null;
            if (url == null || !url.StartsWith(ApiOrigin + "/", StringComparison.Ordinal)) return false;
            if (url.IndexOf('#') >= 0) return false;
            var query = url.IndexOf('?');
            var path = (query < 0 ? url : url.Substring(0, query)).Substring(ApiOrigin.Length);
            if (path.IndexOfAny(new[] { '%', '\\' }) >= 0) return false;
            string? id = null;
            if (!string.Equals(path, ReleasesPath, StringComparison.Ordinal))
            {
                const string head = "/repositories/", tail = "/releases";
                if (!path.StartsWith(head, StringComparison.Ordinal) || !path.EndsWith(tail, StringComparison.Ordinal)) return false;
                var digits = path.Length > head.Length + tail.Length ? path.Substring(head.Length, path.Length - head.Length - tail.Length) : "";
                if (digits.Length == 0 || digits.Length > 19 || !digits.All(c => c >= '0' && c <= '9')) return false;
                if (knownRepositoryId != null && !string.Equals(digits, knownRepositoryId, StringComparison.Ordinal)) return false;
                id = digits;
            }
            if (!Uri.TryCreate(url, UriKind.Absolute, out var u) || u.Scheme != Uri.UriSchemeHttps || u.Host != "api.github.com"
                || !u.IsDefaultPort || u.UserInfo.Length != 0 || !string.Equals(u.AbsolutePath, path, StringComparison.Ordinal))
                return false;
            repositoryId = id;
            return true;
        }

        private static bool IsTrue(JsonElement e, string name) =>
            e.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.True;

        private static string? Text(JsonElement e, string name) =>
            e.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;
    }
}
