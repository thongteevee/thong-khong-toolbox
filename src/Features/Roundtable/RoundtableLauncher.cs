using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Win32;

namespace Toolbox.Roundtable
{
    // Launcher for AI Roundtable, the "game" the Toolbox ships with.
    // The app files travel inside ThongKhongToolbox.exe as the "Roundtable.App.zip" resource.
    // Install copies them to %LOCALAPPDATA%\ThongKhongToolbox\Roundtable\app-<version>.
    // Chats, uploads and memory live in ...\Roundtable\data, which install and update never touch.
    // Old app folders are kept (never deleted), per the repository's user-data rule.
    internal sealed class RoundtableLauncher
    {
        internal const int Port = 3737;
        internal const string ResourceName = "Roundtable.App.zip";
        internal static readonly string Root = Path.Combine(LocalData.ToolboxFolder, "Roundtable");
        internal static string DataFolder { get { return Path.Combine(Root, "data"); } }
        internal static string Url { get { return "http://127.0.0.1:" + Port + "/"; } }
        private static string CurrentMarker { get { return Path.Combine(Root, "current.txt"); } }

        private Process server;
        private RoundtableHostBridge hostBridge;
        private readonly Action<string> log;
        private readonly int serverPort;
        internal string ServerUrl { get { return "http://127.0.0.1:" + serverPort + "/"; } }

        internal RoundtableLauncher(Action<string> logger) : this(logger, Port) { }
        internal RoundtableLauncher(Action<string> logger, int port)
        {
            if (port < 1 || port > 65535) throw new ArgumentOutOfRangeException("port");
            log = logger ?? delegate { };
            serverPort = port;
        }

        // ---------- Versions and install ----------
        internal static string BundledVersion()
        {
            using (var stream = Bundle())
            {
                if (stream == null) return null;
                using (var sha = SHA256.Create())
                {
                    var hash = sha.ComputeHash(stream);
                    var text = new StringBuilder();
                    for (var i = 0; i < 6; i++) text.Append(hash[i].ToString("x2"));
                    return text.ToString();
                }
            }
        }

        internal static string InstalledVersion()
        {
            var folder = InstalledFolder();
            return folder == null ? null : Path.GetFileName(folder).Substring("app-".Length);
        }

        internal static string InstalledFolder()
        {
            try
            {
                if (!File.Exists(CurrentMarker)) return null;
                var name = File.ReadAllText(CurrentMarker).Trim();
                if (!name.StartsWith("app-", StringComparison.Ordinal) || name.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0) return null;
                var folder = Path.Combine(Root, name);
                return File.Exists(Path.Combine(folder, "server.js")) ? folder : null;
            }
            catch (IOException) { return null; }
            catch (UnauthorizedAccessException) { return null; }
        }

        internal static bool UpdateAvailable()
        {
            var bundled = BundledVersion();
            return bundled != null && bundled != InstalledVersion();
        }

        // Extracts the bundled app into a new versioned folder. Never overwrites or deletes existing folders.
        internal static string Install()
        {
            var version = BundledVersion();
            if (version == null) throw new InvalidOperationException("This Toolbox build does not include AI Roundtable. Rebuild with -RoundtableDirectory.");
            var target = Path.Combine(Root, "app-" + version);
            if (!File.Exists(Path.Combine(target, "server.js")))
            {
                var staging = Path.Combine(Root, "staging-" + Guid.NewGuid().ToString("N"));
                Directory.CreateDirectory(staging);
                using (var stream = Bundle())
                using (var zip = new ZipArchive(stream, ZipArchiveMode.Read))
                {
                    var rootPath = Path.GetFullPath(staging) + Path.DirectorySeparatorChar;
                    foreach (var entry in zip.Entries)
                    {
                        var path = Path.GetFullPath(Path.Combine(staging, entry.FullName.Replace('/', Path.DirectorySeparatorChar)));
                        if (!path.StartsWith(rootPath, StringComparison.OrdinalIgnoreCase)) throw new InvalidDataException("Unsafe path in the Roundtable bundle.");
                        if (entry.FullName.EndsWith("/", StringComparison.Ordinal)) { Directory.CreateDirectory(path); continue; }
                        Directory.CreateDirectory(Path.GetDirectoryName(path));
                        using (var input = entry.Open())
                        using (var output = File.Create(path)) input.CopyTo(output);
                    }
                }
                if (!File.Exists(Path.Combine(staging, "server.js"))) throw new InvalidDataException("The Roundtable bundle is missing server.js.");
                if (Directory.Exists(target)) target = Path.Combine(Root, "app-" + version + "-" + Guid.NewGuid().ToString("N").Substring(0, 6));
                Directory.Move(staging, target);
            }
            Directory.CreateDirectory(DataFolder);
            File.WriteAllText(CurrentMarker, Path.GetFileName(target));
            return target;
        }

        private static Stream Bundle() { return Assembly.GetExecutingAssembly().GetManifestResourceStream(ResourceName); }

        // ---------- Requirements ----------
        internal static string FindNode()
        {
            var found = FindOnPath("node", ".exe");
            if (found != null) return found;
            foreach (var folder in new[] { Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86) })
            {
                if (string.IsNullOrEmpty(folder)) continue;
                var candidate = Path.Combine(folder, "nodejs", "node.exe");
                if (File.Exists(candidate)) return candidate;
            }
            return null;
        }

        internal static string BuildExtraPathString()
        {
            return string.Join(Path.PathSeparator.ToString(), new List<string>(ExtraSearchFolders()).ToArray());
        }

        private static IEnumerable<string> ExtraSearchFolders()
        {
            var home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
            return new[]
            {
                Path.Combine(home, ".local", "bin"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "npm"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "agy", "bin"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "Ollama"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Microsoft", "WinGet", "Links"),
                Path.Combine(home, ".grok", "bin"),
            };
        }

        // Optimization: resolve multiple commands in one deduplicated pass over PATH directories instead of repeating
        // PATH splitting and file checks N times (used by RoundtableHostBridge GET /tools).
        internal static Dictionary<string, string> FindManyOnPath(IEnumerable<string> commands, params string[] extensions)
        {
            if (extensions.Length == 0) extensions = new[] { ".exe", ".cmd", ".bat", "" };
            var targetList = new List<string>();
            var resolved = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            foreach (var command in commands)
            {
                if (string.IsNullOrWhiteSpace(command) || resolved.ContainsKey(command)) continue;
                targetList.Add(command);
                resolved[command] = null;
            }
            if (targetList.Count == 0) return resolved;

            var path = Environment.GetEnvironmentVariable("PATH") ?? "";
            var rawFolders = new List<string>(path.Split(Path.PathSeparator));
            rawFolders.AddRange(ExtraSearchFolders());
            var seenDirs = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            int remaining = targetList.Count;
            foreach (var folder in rawFolders)
            {
                if (remaining == 0 || string.IsNullOrWhiteSpace(folder)) continue;
                // A relative PATH entry would resolve against the current folder, such as Downloads.
                var directory = folder.Trim().Trim('"');
                if (!IsAbsoluteDirectory(directory) || !seenDirs.Add(directory) || !Directory.Exists(directory)) continue;
                Dictionary<string, string> filesByName = null;
                try
                {
                    filesByName = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
                    foreach (var fullPath in Directory.GetFiles(directory))
                    {
                        var fileName = Path.GetFileName(fullPath);
                        if (!filesByName.ContainsKey(fileName)) filesByName[fileName] = fullPath;
                    }
                }
                catch (ArgumentException) { continue; }
                catch (UnauthorizedAccessException) { continue; }
                catch (IOException) { continue; }
                foreach (var command in targetList)
                {
                    if (resolved[command] != null) continue;
                    foreach (var extension in extensions)
                    {
                        string hit;
                        if (filesByName.TryGetValue(command + extension, out hit))
                        {
                            resolved[command] = hit;
                            remaining--;
                            break;
                        }
                    }
                }
            }
            return resolved;
        }

        // Finds a command on PATH the way cmd.exe does (npm installs .cmd shims).
        internal static string FindOnPath(string command, params string[] extensions)
        {
            /* Old unbatched loop kept for clarity; delegated to deduplicated FindManyOnPath:
            if (extensions.Length == 0) extensions = new[] { ".exe", ".cmd", ".bat", "" };
            var path = Environment.GetEnvironmentVariable("PATH") ?? "";
            var extra = new List<string>(path.Split(Path.PathSeparator));
            extra.AddRange(ExtraSearchFolders());
            foreach (var folder in extra)
            {
                if (string.IsNullOrWhiteSpace(folder)) continue;
                var directory = folder.Trim().Trim('"');
                if (!IsAbsoluteDirectory(directory)) continue;
                foreach (var extension in extensions)
                {
                    try
                    {
                        var candidate = Path.Combine(directory, command + extension);
                        if (File.Exists(candidate)) return candidate;
                    }
                    catch (ArgumentException) { }
                }
            }
            return null;
            */
            string hit;
            return FindManyOnPath(new[] { command }, extensions).TryGetValue(command, out hit) ? hit : null;
        }

        private static bool IsAbsoluteDirectory(string directory)
        {
            // GetPathRoot distinguishes drive-absolute and UNC paths from C:folder and \folder on .NET Framework.
            try
            {
                var root = Path.GetPathRoot(directory);
                return !string.IsNullOrEmpty(root) && (root.StartsWith(@"\\", StringComparison.Ordinal) ||
                    (root.Length == 3 && root[1] == ':' && (root[2] == '\\' || root[2] == '/')));
            }
            catch (ArgumentException) { return false; }
        }

        internal sealed class Requirement
        {
            public string Name { get; set; }
            public string Command { get; set; }
            public string Path { get; set; }
            public string Help { get; set; }
            public string Link { get; set; }
            public string InstallCommand { get; set; }
            public bool Ok { get { return Path != null; } }
            public bool CanAutoInstall { get { return !string.IsNullOrEmpty(InstallCommand); } }
        }

        // Launcher-only prerequisite: Node.js is needed before the Roundtable webapp can boot.
        // All AI CLI detection, one-click CLI installs, sign-ins, API keys, and CLI<->API switches live inside the Roundtable webapp (`cli-setup.js` + `public/tools-panel.js`).
        internal static List<Requirement> CheckRequirements()
        {
            return new List<Requirement> {
                new Requirement {
                    Name = "Node.js",
                    Command = "node",
                    Path = FindNode(),
                    Help = "Required to start the local AI Roundtable web server. Install the LTS version.",
                    Link = "https://nodejs.org/",
                    InstallCommand = "winget install OpenJS.NodeJS.LTS --accept-package-agreements --accept-source-agreements",
                },
            };
        }

        internal static void RefreshProcessPath()
        {
            var merged = new List<string>();
            foreach (var raw in new[] {
                Environment.GetEnvironmentVariable("Path", EnvironmentVariableTarget.Machine),
                Environment.GetEnvironmentVariable("Path", EnvironmentVariableTarget.User),
                Environment.GetEnvironmentVariable("PATH")
            })
            {
                if (string.IsNullOrWhiteSpace(raw)) continue;
                foreach (var entry in raw.Split(Path.PathSeparator))
                {
                    var trimmed = entry.Trim().Trim('"');
                    if (string.IsNullOrWhiteSpace(trimmed) || !IsAbsoluteDirectory(trimmed)) continue;
                    if (!merged.Exists(x => string.Equals(x, trimmed, StringComparison.OrdinalIgnoreCase))) merged.Add(trimmed);
                }
            }
            Environment.SetEnvironmentVariable("PATH", string.Join(Path.PathSeparator.ToString(), merged.ToArray()));
        }

        internal static string EncodePowerShell(string script)
        {
            return Convert.ToBase64String(Encoding.Unicode.GetBytes(script ?? ""));
        }

        internal static string BuildInstallScript(string command)
        {
            if (string.IsNullOrWhiteSpace(command)) return "";
            return "$ErrorActionPreference = 'Stop'\n" + command + "\nif ($LASTEXITCODE -and $LASTEXITCODE -ne 0) { exit $LASTEXITCODE }\n";
        }

        internal static string BuildInstallScript(Requirement item)
        {
            return item == null ? "" : BuildInstallScript(item.InstallCommand);
        }

        internal static async Task<int> RunPowerShellAsync(string script, Action<string> onLine, CancellationToken token)
        {
            RefreshProcessPath();
            var encoded = EncodePowerShell(script);
            var info = new ProcessStartInfo("powershell.exe", "-NoProfile -ExecutionPolicy Bypass -EncodedCommand " + encoded)
            {
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
            };
            using (var process = new Process { StartInfo = info, EnableRaisingEvents = true })
            {
                var exit = new TaskCompletionSource<int>();
                DataReceivedEventHandler forward = delegate(object sender, DataReceivedEventArgs args)
                {
                    if (!string.IsNullOrWhiteSpace(args.Data) && onLine != null) onLine(args.Data);
                };
                process.OutputDataReceived += forward;
                process.ErrorDataReceived += forward;
                process.Exited += delegate { try { exit.TrySetResult(process.ExitCode); } catch { } };
                process.Start();
                process.BeginOutputReadLine();
                process.BeginErrorReadLine();
                using (token.Register(delegate { try { if (!process.HasExited) process.Kill(); } catch { } exit.TrySetCanceled(); }))
                {
                    var code = await exit.Task;
                    RefreshProcessPath();
                    return code;
                }
            }
        }

        internal async Task InstallRequirementAsync(Requirement item, CancellationToken token)
        {
            if (item == null || !item.CanAutoInstall) throw new InvalidOperationException("No automatic installer is configured for this runtime.");
            log("Installing " + item.Name + "…");
            var code = await RunPowerShellAsync(BuildInstallScript(item), log, token);
            if (code != 0) throw new InvalidOperationException(item.Name + " install exited with code " + code + ". Try clicking Docs or check the log.");
            log("Installed " + item.Name + ".");
        }

        // ---------- Server ----------
        internal static bool IsServerUp()
        {
            return IsServerUp(Url);
        }

        internal static bool IsServerUp(string baseUrl)
        {
            try
            {
                var request = (HttpWebRequest)WebRequest.Create(baseUrl + "api/meta");
                request.Timeout = 1200;
                request.Proxy = null;
                using (var response = (HttpWebResponse)request.GetResponse()) return response.StatusCode == HttpStatusCode.OK;
            }
            catch (WebException) { return false; }
        }

        internal bool OwnsServer { get { return server != null && !server.HasExited; } }

        internal async Task StartAsync(string userName, CancellationToken token)
        {
            if (await Task.Run(() => IsServerUp(ServerUrl))) { log("Roundtable is already running."); return; }
            var folder = InstalledFolder();
            if (folder == null || UpdateAvailable())
            {
                log(folder == null ? "Installing AI Roundtable…" : "Updating AI Roundtable…");
                folder = await Task.Run(() => Install());
                log("Installed to " + folder);
            }
            var node = FindNode();
            if (node == null) throw new InvalidOperationException("Node.js was not found. Install it from nodejs.org, then choose Start again.");
            var info = new ProcessStartInfo(node, "server.js")
            {
                WorkingDirectory = folder, UseShellExecute = false, CreateNoWindow = true,
                RedirectStandardOutput = true, RedirectStandardError = true,
            };
            var searchPath = new List<string>((info.EnvironmentVariables["PATH"] ?? "").Split(Path.PathSeparator));
            searchPath.RemoveAll(entry => !IsAbsoluteDirectory(entry.Trim().Trim('"')));
            var nodeDir = Path.GetDirectoryName(node);
            if (!string.IsNullOrEmpty(nodeDir) && !searchPath.Exists(entry => string.Equals(entry, nodeDir, StringComparison.OrdinalIgnoreCase))) searchPath.Add(nodeDir);
            foreach (var directory in ExtraSearchFolders())
            {
                if (IsAbsoluteDirectory(directory) && Directory.Exists(directory)
                    && !searchPath.Exists(entry => string.Equals(entry, directory, StringComparison.OrdinalIgnoreCase)))
                    searchPath.Add(directory);
            }
            info.EnvironmentVariables["PATH"] = string.Join(Path.PathSeparator.ToString(), searchPath.ToArray());
            info.EnvironmentVariables["DATA_DIR"] = DataFolder;
            info.EnvironmentVariables["PORT"] = serverPort.ToString();
            info.EnvironmentVariables["HOST"] = "127.0.0.1";
            if (hostBridge == null) hostBridge = new RoundtableHostBridge(log);
            info.EnvironmentVariables["ROUNDTABLE_HOST_URL"] = hostBridge.BaseUrl;
            info.EnvironmentVariables["ROUNDTABLE_HOST_TOKEN"] = hostBridge.Token;
            if (!string.IsNullOrWhiteSpace(userName)) info.EnvironmentVariables["USER_NAME"] = userName.Trim();
            server = new Process { StartInfo = info, EnableRaisingEvents = true };
            server.OutputDataReceived += delegate(object sender, DataReceivedEventArgs args) { if (args.Data != null) log(args.Data); };
            server.ErrorDataReceived += delegate(object sender, DataReceivedEventArgs args) { if (args.Data != null) log(args.Data); };
            server.Exited += delegate { log("Roundtable server stopped."); };
            log("Starting server…");
            server.Start();
            server.BeginOutputReadLine();
            server.BeginErrorReadLine();
            var startupTime = Stopwatch.StartNew();
            while (startupTime.Elapsed < TimeSpan.FromSeconds(20))
            {
                token.ThrowIfCancellationRequested();
                if (server.HasExited) throw new InvalidOperationException("The Roundtable server exited. See the log below.");
                if (await Task.Run(() => IsServerUp(ServerUrl))) { log("Ready at " + ServerUrl); return; }
                await Task.Delay(250, token);
            }
            throw new TimeoutException("The Roundtable server did not answer within 20 seconds.");
        }

        // Asks the server to shut down (it stops its AI processes), then ends our process tree if still running.
        internal async Task StopAsync()
        {
            try
            {
                var request = (HttpWebRequest)WebRequest.Create(ServerUrl + "api/shutdown");
                request.Method = "POST"; request.Timeout = 3000; request.Proxy = null; request.ContentLength = 0;
                await Task.Run(() => { using (request.GetResponse()) { } });
            }
            catch (WebException) { }
            for (var waited = 0; waited < 4000 && await Task.Run(() => IsServerUp(ServerUrl)); waited += 250) await Task.Delay(250);
            if (OwnsServer) server.WaitForExit(3000);
            if (OwnsServer)
            {
                var kill = new ProcessStartInfo("taskkill", "/PID " + server.Id + " /T /F") { UseShellExecute = false, CreateNoWindow = true };
                using (var process = Process.Start(kill)) process.WaitForExit(5000);
            }
            server = null;
            if (hostBridge != null) { hostBridge.Dispose(); hostBridge = null; }
        }

        // ---------- Game window ----------
        // Opens Roundtable as its own app window (Edge app mode, separate profile), like a game launched from Steam.
        internal static void OpenWindow()
        {
            // The native desktop app (Roundtable.exe, .NET 8 + WebView2) when it's installed and can run here.
            var desktop = DesktopAppPath();
            if (desktop != null)
            {
                Process.Start(new ProcessStartInfo(desktop, "--url " + Url) { UseShellExecute = false, WorkingDirectory = Path.GetDirectoryName(desktop) });
                return;
            }
            var edge = FindEdge();
            var profile = Path.Combine(Root, "window-profile");
            if (edge != null)
            {
                ClearMicrophoneBlock(profile);
                var arguments = "--app=" + Url + " --user-data-dir=\"" + profile + "\" --window-size=1280,860 --no-first-run --no-default-browser-check";
                Process.Start(new ProcessStartInfo(edge, arguments) { UseShellExecute = false });
            }
            else Process.Start(new ProcessStartInfo(Url) { UseShellExecute = true });
        }

        // The browser version: same server and chats, in the user's default browser.
        internal static void OpenInBrowser()
        {
            Process.Start(new ProcessStartInfo(Url) { UseShellExecute = true });
        }

        // <installed app>\desktop\Roundtable.exe, or null if it's missing or the .NET 8 Desktop Runtime isn't installed
        // (then the Edge app window is used instead).
        internal static string DesktopAppPath()
        {
            var folder = InstalledFolder();
            if (folder == null) return null;
            var exe = Path.Combine(folder, "desktop", "Roundtable.exe");
            return File.Exists(exe) && DesktopRuntimeInstalled() ? exe : null;
        }

        internal static bool DesktopRuntimeInstalled()
        {
            foreach (var root in new[] { Environment.GetEnvironmentVariable("DOTNET_ROOT"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "dotnet") })
            {
                if (string.IsNullOrEmpty(root)) continue;
                var shared = Path.Combine(root, "shared", "Microsoft.WindowsDesktop.App");
                try
                {
                    if (!Directory.Exists(shared)) continue;
                    // Roundtable.exe targets .NET 8 and rolls forward to newer major versions.
                    foreach (var version in Directory.GetDirectories(shared))
                    {
                        var name = Path.GetFileName(version);
                        var dot = name.IndexOf('.');
                        int major;
                        if (dot > 0 && int.TryParse(name.Substring(0, dot), out major) && major >= 8) return true;
                    }
                }
                catch (IOException) { }
                catch (UnauthorizedAccessException) { }
            }
            return false;
        }

        // The app window has no address bar, so a microphone "Block" saved by Edge can't be undone from the window.
        // Before opening it, turn a saved block for Roundtable's own address back into "ask", so Talk prompts again.
        // Only when the window's profile isn't open (Edge would overwrite the file), and with a backup first.
        internal static bool ClearMicrophoneBlock(string profile)
        {
            var preferences = Path.Combine(profile, "Default", "Preferences");
            try
            {
                if (!File.Exists(preferences)) return false;
                var lockFile = Path.Combine(profile, "lockfile");
                if (File.Exists(lockFile))
                {
                    try { using (new FileStream(lockFile, FileMode.Open, FileAccess.ReadWrite, FileShare.None)) { } }
                    catch (IOException) { return false; } // the window is open
                }
                var json = LocalData.Json();
                var root = json.DeserializeObject(File.ReadAllText(preferences, Encoding.UTF8)) as Dictionary<string, object>;
                var entries = Child(Child(Child(Child(root, "profile"), "content_settings"), "exceptions"), "media_stream_mic");
                if (entries == null) return false;
                var prefixes = new[] { Url.TrimEnd('/') + ",", "http://localhost:" + Port + "," };
                var changed = false;
                foreach (var key in new List<string>(entries.Keys))
                {
                    var entry = entries[key] as Dictionary<string, object>;
                    object setting;
                    int value;
                    if (Array.Exists(prefixes, p => key.StartsWith(p, StringComparison.OrdinalIgnoreCase)) && entry != null
                        && entry.TryGetValue("setting", out setting) && setting != null
                        && int.TryParse(Convert.ToString(setting, System.Globalization.CultureInfo.InvariantCulture), out value) && value == 2)
                    {
                        entries.Remove(key);
                        changed = true;
                    }
                }
                if (!changed) return false;
                var backup = preferences + ".before-mic-reset-" + DateTime.Now.ToString("yyyyMMddHHmmssfff");
                if (File.Exists(backup)) backup += "-" + Guid.NewGuid().ToString("N").Substring(0, 6);
                File.Copy(preferences, backup, false);
                File.WriteAllText(preferences, json.Serialize(root), new UTF8Encoding(false));
                return true;
            }
            catch (Exception error)
            {
                if (error is IOException || error is UnauthorizedAccessException || error is ArgumentException
                    || error is InvalidOperationException || error is FormatException || error is InvalidCastException) return false;
                throw;
            }
        }

        private static Dictionary<string, object> Child(Dictionary<string, object> parent, string name)
        {
            object value;
            return parent != null && parent.TryGetValue(name, out value) ? value as Dictionary<string, object> : null;
        }

        internal static string FindEdge()
        {
            foreach (var hive in new[] { Registry.CurrentUser, Registry.LocalMachine })
            {
                try
                {
                    using (var key = hive.OpenSubKey(@"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\msedge.exe"))
                    {
                        var value = key == null ? null : key.GetValue(null) as string;
                        if (!string.IsNullOrEmpty(value) && File.Exists(value.Trim('"'))) return value.Trim('"');
                    }
                }
                catch (System.Security.SecurityException) { }
            }
            foreach (var folder in new[] { Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles) })
            {
                if (string.IsNullOrEmpty(folder)) continue;
                var candidate = Path.Combine(folder, "Microsoft", "Edge", "Application", "msedge.exe");
                if (File.Exists(candidate)) return candidate;
            }
            return null;
        }

        internal static void OpenDataFolder()
        {
            Directory.CreateDirectory(DataFolder);
            Process.Start(new ProcessStartInfo("explorer.exe", "\"" + DataFolder + "\"") { UseShellExecute = false });
        }
    }

    public sealed class RoundtableSettings
    {
        public string UserName { get; set; }
        public bool StopOnClose { get; set; }
        public RoundtableSettings() { UserName = Environment.UserName; StopOnClose = false; }
    }
}
