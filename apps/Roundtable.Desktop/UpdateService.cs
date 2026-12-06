using System;
using System.Diagnostics;
using System.IO;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Threading;
using System.Threading.Tasks;

namespace Roundtable.Desktop
{
    // A downloaded RoundtableSetup.exe and the SHA256SUMS.txt it was checked against.
    internal sealed record VerifiedSetup(string Path, string Sums);

    // Asks GitHub for a newer Roundtable, downloads it and checks it against SHA256SUMS.txt before it may run.
    // Sends only a generic User-Agent with the app version: no user name, paths or other personal data.
    internal static class UpdateService
    {
        private const string ReleasesUrl = "https://api.github.com/repos/thongteevee/thong-khong-toolbox/releases";
        private const int PageSize = 100;
        // A safety stop only: reaching it without the last page reports the check as failed, never "up to date".
        private const int MaxPages = 100;
        private const int MaxSumsBytes = 64 * 1024;
        // A download that sends nothing for this long is stopped and can be retried.
        private static readonly TimeSpan StallTimeout = TimeSpan.FromSeconds(30);
        private const long MaxSetupBytes = 512L * 1024 * 1024;
        private static readonly HttpClient Http = CreateClient();

        public static Version CurrentVersion { get; } =
            UpdateMath.Normalize(typeof(Program).Assembly.GetName().Version ?? new Version(0, 0, 0));

        // True when the last FindUpdateAsync could not reach GitHub or read its answer.
        public static bool LastCheckFailed { get; private set; }

        private static HttpClient CreateClient()
        {
            var client = new HttpClient { Timeout = Timeout.InfiniteTimeSpan }; // per-call timeouts below
            client.DefaultRequestHeaders.UserAgent.Add(new ProductInfoHeaderValue("Roundtable", CurrentVersionText()));
            return client;
        }

        private static string CurrentVersionText() =>
            UpdateMath.Normalize(typeof(Program).Assembly.GetName().Version ?? new Version(0, 0, 0)).ToString();

        // The newest release that is newer than this app, or null (also when offline: never throws for network trouble).
        // Reads every page of releases (until GitHub has no next page) and picks the newest eligible one across all
        // of them, so an eligible release beyond the first page is never missed. If the safety limit stops it early,
        // the check counts as failed (LastCheckFailed) and returns null.
        public static async Task<UpdateRelease?> FindUpdateAsync(CancellationToken cancel)
        {
            try
            {
                UpdateRelease? latest = null;
                var complete = false;
                var url = ReleasesUrl + "?per_page=" + PageSize + "&page=1";
                string? repositoryId = null; // GitHub's numeric repo id, pinned once a rel="next" link uses it
                for (var page = 1; page <= MaxPages; page++)
                {
                    using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancel);
                    timeout.CancelAfter(TimeSpan.FromSeconds(15));
                    using var request = new HttpRequestMessage(HttpMethod.Get, url);
                    request.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("application/vnd.github+json"));
                    using var response = await Http.SendAsync(request, HttpCompletionOption.ResponseContentRead, timeout.Token).ConfigureAwait(false);
                    if (!response.IsSuccessStatusCode)
                    {
                        LastCheckFailed = true;
                        return null;
                    }
                    var json = await response.Content.ReadAsStringAsync(timeout.Token).ConfigureAwait(false);
                    var count = ReleaseCount(json);
                    if (count < 0)
                    {
                        LastCheckFailed = true; // not a release list: GitHub's answer could not be read
                        return null;
                    }
                    var best = UpdateMath.PickLatest(json);
                    if (best != null && (latest == null || best.Version > latest.Version)) latest = best;
                    var next = NextPageUrl(response, ref repositoryId, out var linkBroken);
                    if (linkBroken)
                    {
                        // GitHub said there is a next page but its URL is unreadable or not Roundtable's
                        // release list: the remaining pages can't be read, so this is "couldn't check".
                        LastCheckFailed = true;
                        return null;
                    }
                    if (next == null)
                    {
                        complete = true; // GitHub sent no rel="next": this was the last page
                        break;
                    }
                    url = next;
                }
                // Stopped by the safety limit: a later page could hold a higher version, so withhold any partial
                // result and say "couldn't check", never "up to date".
                if (!complete)
                {
                    LastCheckFailed = true;
                    return null;
                }
                LastCheckFailed = false;
                return latest != null && UpdateMath.IsNewer(latest.Version, CurrentVersion) ? latest : null;
            }
            catch (Exception error) when (error is HttpRequestException || error is OperationCanceledException
                                          || error is IOException || error is InvalidOperationException
                                          || error is System.Text.DecoderFallbackException)
            {
                LastCheckFailed = true;
                return null;
            }
        }

        // The rel="next" URL from GitHub's Link header, or null on the last page. broken is true when a
        // rel="next" entry exists but its URL is malformed or not under Roundtable's release list.
        // Accepts GitHub's numeric /repositories/<id>/releases form; the first id seen is pinned in repositoryId
        // and every later page must use the same one.
        private static string? NextPageUrl(HttpResponseMessage response, ref string? repositoryId, out bool broken)
        {
            broken = false;
            if (!response.Headers.TryGetValues("Link", out var headers)) return null;
            foreach (var header in headers)
            {
                foreach (var part in header.Split(','))
                {
                    var entry = part.Trim();
                    var close = entry.IndexOf('>');
                    if (close < 0) { if (entry.Contains("rel=\"next\"", StringComparison.Ordinal)) broken = true; continue; }
                    var parameters = entry.Substring(close + 1).Split(';');
                    var isNext = false;
                    foreach (var p in parameters)
                        if (string.Equals(p.Trim(), "rel=\"next\"", StringComparison.Ordinal)) isNext = true;
                    if (!isNext) continue;
                    if (!entry.StartsWith("<", StringComparison.Ordinal)) { broken = true; return null; }
                    var url = entry.Substring(1, close - 1);
                    if (!UpdateMath.IsReleasesPageUrl(url, repositoryId, out var id)) { broken = true; return null; }
                    if (id != null) repositoryId = id;
                    return url;
                }
            }
            return null;
        }

        // Number of releases in one page of the list, or -1 when the text is not a JSON array.
        private static int ReleaseCount(string json)
        {
            try
            {
                using var doc = System.Text.Json.JsonDocument.Parse(json);
                return doc.RootElement.ValueKind == System.Text.Json.JsonValueKind.Array ? doc.RootElement.GetArrayLength() : -1;
            }
            catch (System.Text.Json.JsonException) { return -1; }
        }

        // Downloads SHA256SUMS.txt and RoundtableSetup.exe into a new, uniquely named folder and checks the hash.
        // Throws InvalidDataException when the file is missing from SHA256SUMS.txt or does not match it.
        // Throws TimeoutException when GitHub stops sending for StallTimeout (the user can try again);
        // OperationCanceledException only for the caller's own cancel.
        public static async Task<VerifiedSetup> DownloadVerifiedAsync(UpdateRelease release, IProgress<double?> progress, CancellationToken cancel)
        {
            if (release.SumsUrl == null)
                throw new InvalidDataException("This release has no " + UpdateMath.SumsName + ", so it can't be verified. It won't be installed.");
            if (!UpdateMath.IsAssetUrl(release.SetupUrl, release.Tag, UpdateMath.SetupName)
                || !UpdateMath.IsAssetUrl(release.SumsUrl, release.Tag, UpdateMath.SumsName))
                throw new InvalidDataException("This update does not come from Roundtable's GitHub releases.");
            try
            {
                return await DownloadCheckedAsync(release, release.SumsUrl, progress, cancel).ConfigureAwait(false);
            }
            catch (OperationCanceledException) when (!cancel.IsCancellationRequested)
            {
                throw new TimeoutException("The download stalled. Check your connection and try again.");
            }
        }

        private static async Task<VerifiedSetup> DownloadCheckedAsync(UpdateRelease release, string sumsUrl, IProgress<double?> progress, CancellationToken cancel)
        {

            var folder = Path.Combine(MainWindow.Root, "updates",
                DateTime.Now.ToString("yyyyMMdd-HHmmss", System.Globalization.CultureInfo.InvariantCulture) + "-" + Guid.NewGuid().ToString("N"));
            if (Directory.Exists(folder)) throw new IOException("The update folder already exists.");
            Directory.CreateDirectory(folder);

            progress.Report(null);
            var sums = await DownloadSumsAsync(sumsUrl, cancel).ConfigureAwait(false);
            if (UpdateMath.ExpectedHash(sums, UpdateMath.SetupName) == null)
                throw new InvalidDataException(UpdateMath.SumsName + " has no single valid line for " + UpdateMath.SetupName + ", so it was not downloaded.");

            var path = Path.Combine(folder, UpdateMath.SetupName);
            // Inactivity timeout: restarted before the request and before every read, so a slow but moving
            // download goes on and a stalled one stops.
            using var stall = CancellationTokenSource.CreateLinkedTokenSource(cancel);
            stall.CancelAfter(StallTimeout);
            using (var response = await Http.GetAsync(release.SetupUrl, HttpCompletionOption.ResponseHeadersRead, stall.Token).ConfigureAwait(false))
            {
                response.EnsureSuccessStatusCode();
                var total = response.Content.Headers.ContentLength;
                if (total > MaxSetupBytes) throw new InvalidDataException("The update is too large.");
                stall.CancelAfter(StallTimeout);
                using var source = await response.Content.ReadAsStreamAsync(stall.Token).ConfigureAwait(false);
                using var target = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None, 81920, useAsync: true);
                var buffer = new byte[81920];
                long done = 0;
                int read;
                var lastPercent = -1;
                while (true)
                {
                    stall.CancelAfter(StallTimeout);
                    read = await source.ReadAsync(buffer.AsMemory(0, buffer.Length), stall.Token).ConfigureAwait(false);
                    if (read <= 0) break;
                    done += read;
                    if (done > MaxSetupBytes) throw new InvalidDataException("The update is too large.");
                    await target.WriteAsync(buffer.AsMemory(0, read), cancel).ConfigureAwait(false);
                    if (total is long t && t > 0)
                    {
                        var percent = (int)Math.Min(100, done * 100 / t);
                        if (percent != lastPercent) { lastPercent = percent; progress.Report(percent); }
                    }
                }
                await target.FlushAsync(cancel).ConfigureAwait(false);
            }

            progress.Report(null);
            bool ok;
            using (var file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read))
                ok = UpdateMath.HashMatches(file, sums, UpdateMath.SetupName);
            if (!ok)
                throw new InvalidDataException("The download does not match " + UpdateMath.SumsName + ". It was not run.");
            return new VerifiedSetup(path, sums);
        }

        // Checks the hash once more while holding the file open (no one can change it), then starts it.
        // Setup runs quietly and reopens Roundtable when it is done (/RELAUNCH, matched by ShouldRelaunch in Roundtable.iss).
        // Program.Main calls this only after the old app has stopped its server and released its single-instance mutex.
        public static void StartVerified(VerifiedSetup setup)
        {
            using var file = new FileStream(setup.Path, FileMode.Open, FileAccess.Read, FileShare.Read);
            if (!UpdateMath.HashMatches(file, setup.Sums, UpdateMath.SetupName))
                throw new InvalidDataException("The download changed after it was checked. It was not run.");
            var info = new ProcessStartInfo(setup.Path)
            {
                UseShellExecute = false,
                WorkingDirectory = Path.GetDirectoryName(setup.Path)!,
            };
            info.ArgumentList.Add("/SILENT");
            info.ArgumentList.Add("/SUPPRESSMSGBOXES");
            info.ArgumentList.Add("/NORESTART");
            info.ArgumentList.Add("/RELAUNCH");
            using var process = Process.Start(info) ?? throw new IOException("Setup did not start.");
        }

        private static async Task<string> DownloadSumsAsync(string url, CancellationToken cancel)
        {
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancel);
            timeout.CancelAfter(TimeSpan.FromSeconds(30));
            using var response = await Http.GetAsync(url, HttpCompletionOption.ResponseHeadersRead, timeout.Token).ConfigureAwait(false);
            response.EnsureSuccessStatusCode();
            if (response.Content.Headers.ContentLength > MaxSumsBytes) throw new InvalidDataException(UpdateMath.SumsName + " is too large.");
            using var stream = await response.Content.ReadAsStreamAsync(timeout.Token).ConfigureAwait(false);
            var buffer = new byte[MaxSumsBytes + 1];
            var length = 0;
            int read;
            while (length < buffer.Length && (read = await stream.ReadAsync(buffer.AsMemory(length, buffer.Length - length), timeout.Token).ConfigureAwait(false)) > 0)
                length += read;
            if (length > MaxSumsBytes) throw new InvalidDataException(UpdateMath.SumsName + " is too large.");
            return System.Text.Encoding.UTF8.GetString(buffer, 0, length);
        }
    }
}
