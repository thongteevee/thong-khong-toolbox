using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Threading;
using System.Threading.Tasks;

namespace Toolbox.Roundtable
{
    // Finds Node.js and starts, reuses or stops the Roundtable Node server on this PC.
    // Shared by the Toolbox launcher (RoundtableLauncher) and the standalone window (apps\Roundtable.Desktop links
    // this file), so both find Node and start the server the same way. Keep it C# 5 and free of Toolbox-only types:
    // the Toolbox compiles it with the .NET Framework compiler, Roundtable.exe with .NET 8.
    // Node lookup: the node.exe bundled in the app folder (next to server.js) comes first, then node on PATH, then
    // Program Files\nodejs.
    internal sealed class RoundtableServer
    {
        // The Node runtime Build.ps1 stages next to server.js.
        internal const string BundledNodeName = "node.exe";

        // A start that failed, with what to do about it.
        internal sealed class StartException : InvalidOperationException
        {
            internal StartException(string message, string fix) : base(message) { Fix = fix; }
            internal string Fix { get; private set; }
        }

        private readonly string folder;
        private readonly int port;
        private readonly Action<string> log;
        private readonly Queue<string> tail = new Queue<string>();
        private Process process;

        // folder: the app folder holding server.js. Extra environment variables (DATA_DIR, USER_NAME…) go in Environment.
        internal RoundtableServer(string folder, int port, Action<string> logger)
        {
            if (port < 1 || port > 65535) throw new ArgumentOutOfRangeException("port");
            this.folder = folder;
            this.port = port;
            log = logger ?? delegate { };
            Environment = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        }

        internal Dictionary<string, string> Environment { get; private set; }
        // Which node.exe to run; null finds it. Tests set it.
        internal string NodePath { get; set; }
        internal string BaseUrl { get { return "http://127.0.0.1:" + port + "/"; } }
        // True while this object's own server process runs. A reused server is never ours to stop.
        internal bool Owned { get { return process != null && !process.HasExited; } }
        internal bool Reused { get; private set; }
        internal int ProcessId { get { return process == null ? 0 : process.Id; } }

        // Makes sure a Roundtable server answers on the port. Returns true when this call started it, false when one
        // was already running (then it is reused, never started twice).
        internal async Task<bool> EnsureRunningAsync(TimeSpan timeout, CancellationToken token)
        {
            if (Owned && await Task.Run(() => IsServerUp(BaseUrl))) return true;
            if (await Task.Run(() => IsServerUp(BaseUrl)))
            {
                Reused = true;
                log("Roundtable is already running at " + BaseUrl + ".");
                return false;
            }
            if (!IsPortFree(port))
                throw new StartException("Another program is using port " + port + ", so Roundtable can't start its server there.",
                    "Close the program that uses port " + port + " (or a Roundtable server that is still stopping), then open Roundtable again.");
            if (string.IsNullOrEmpty(folder) || !File.Exists(Path.Combine(folder, "server.js")))
                throw new StartException("Roundtable's server files were not found" + (string.IsNullOrEmpty(folder) ? "." : " in " + folder + "."),
                    "Open Roundtable once from the Toolbox (it installs the app files), or reinstall the Toolbox.");
            var node = NodePath ?? FindNode(folder);
            if (node == null || !File.Exists(node))
                throw new StartException("Node.js was not found on this PC. Roundtable needs it to run its local server.",
                    "Install the Node.js LTS from https://nodejs.org/ (or run: winget install OpenJS.NodeJS.LTS), then open Roundtable again.");

            var info = new ProcessStartInfo(node, "server.js")
            {
                WorkingDirectory = folder, UseShellExecute = false, CreateNoWindow = true,
                RedirectStandardOutput = true, RedirectStandardError = true,
            };
            info.EnvironmentVariables["PATH"] = SearchPath(info.EnvironmentVariables["PATH"], node);
            info.EnvironmentVariables["PORT"] = port.ToString();
            info.EnvironmentVariables["HOST"] = "127.0.0.1";
            foreach (var pair in Environment) info.EnvironmentVariables[pair.Key] = pair.Value;
            lock (tail) tail.Clear();
            var started = new Process { StartInfo = info, EnableRaisingEvents = true };
            DataReceivedEventHandler forward = delegate(object sender, DataReceivedEventArgs args)
            {
                if (args.Data == null) return;
                lock (tail) { tail.Enqueue(args.Data); while (tail.Count > 30) tail.Dequeue(); }
                log(args.Data);
            };
            started.OutputDataReceived += forward;
            started.ErrorDataReceived += forward;
            started.Exited += delegate { log("Roundtable server stopped."); };
            log("Starting the Roundtable server…");
            started.Start();
            process = started;
            started.BeginOutputReadLine();
            started.BeginErrorReadLine();
            Reused = false;

            var clock = Stopwatch.StartNew();
            while (clock.Elapsed < timeout)
            {
                if (token.IsCancellationRequested) { await StopAsync(); token.ThrowIfCancellationRequested(); }
                if (started.HasExited)
                {
                    started.WaitForExit(); // let the last output lines arrive
                    process = null;
                    // Another launch won the race for the port: use its server.
                    if (await Task.Run(() => IsServerUp(BaseUrl))) { Reused = true; log("Roundtable is already running at " + BaseUrl + "."); return false; }
                    throw new StartException("The Roundtable server stopped while starting (exit code " + started.ExitCode + ")." + TailText(),
                        "Check that Node.js works (run: node --version). If it keeps failing, reinstall Node.js LTS or update Roundtable from the Toolbox.");
                }
                if (await Task.Run(() => IsServerUp(BaseUrl))) { log("Ready at " + BaseUrl); return true; }
                await Task.Delay(250);
            }
            await StopAsync();
            throw new StartException("The Roundtable server did not answer within " + (int)timeout.TotalSeconds + " seconds." + TailText(),
                "Open Roundtable again. If it keeps happening, restart the PC or update Roundtable from the Toolbox.");
        }

        // Stops the server only if this object started it: asks it to shut down (it stops its AI processes),
        // then ends the process tree if it is still running. A reused server is left alone.
        internal async Task StopAsync()
        {
            var own = process;
            process = null;
            if (own == null) return;
            try
            {
                if (own.HasExited) return;
                await RequestShutdownAsync(BaseUrl);
                await Task.Run(() => own.WaitForExit(5000));
                if (!own.HasExited)
                {
                    var kill = new ProcessStartInfo("taskkill", "/PID " + own.Id + " /T /F") { UseShellExecute = false, CreateNoWindow = true };
                    using (var killer = Process.Start(kill)) killer.WaitForExit(5000);
                }
            }
            catch (InvalidOperationException) { }
            finally { own.Dispose(); }
        }

        private string TailText()
        {
            lock (tail) return tail.Count == 0 ? "" : "\n\nLast output:\n" + string.Join("\n", tail.ToArray());
        }

        // ---------- Shared helpers ----------
        // Asks whatever Roundtable server answers at baseUrl to shut down. Errors mean it is already gone.
        internal static async Task RequestShutdownAsync(string baseUrl)
        {
            try
            {
                var request = (HttpWebRequest)WebRequest.Create(baseUrl + "api/shutdown");
                request.Method = "POST"; request.Timeout = 3000; request.Proxy = null; request.ContentLength = 0;
                await Task.Run(() => { using (request.GetResponse()) { } });
            }
            catch (WebException) { }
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

        // True when nothing listens on the loopback port, so starting a server there can work.
        internal static bool IsPortFree(int port)
        {
            var listener = new TcpListener(IPAddress.Loopback, port);
            try { listener.Start(); return true; }
            catch (SocketException) { return false; }
            finally { try { listener.Stop(); } catch (SocketException) { } }
        }

        // The server's PATH: absolute entries only, plus node's folder and the usual CLI install folders.
        internal static string SearchPath(string current, string node)
        {
            var searchPath = new List<string>((current ?? "").Split(Path.PathSeparator));
            searchPath.RemoveAll(entry => !IsAbsoluteDirectory(entry.Trim().Trim('"')));
            var nodeDir = node == null ? null : Path.GetDirectoryName(node);
            if (!string.IsNullOrEmpty(nodeDir) && !searchPath.Exists(entry => string.Equals(entry, nodeDir, StringComparison.OrdinalIgnoreCase))) searchPath.Add(nodeDir);
            foreach (var directory in ExtraSearchFolders())
            {
                if (IsAbsoluteDirectory(directory) && Directory.Exists(directory)
                    && !searchPath.Exists(entry => string.Equals(entry, directory, StringComparison.OrdinalIgnoreCase)))
                    searchPath.Add(directory);
            }
            return string.Join(Path.PathSeparator.ToString(), searchPath.ToArray());
        }

        // The bundled node.exe in appFolder when it exists, otherwise what fallback finds (null when there is none).
        internal static string ChooseNode(string appFolder, Func<string> fallback)
        {
            if (!string.IsNullOrEmpty(appFolder))
            {
                var bundled = Path.Combine(appFolder, BundledNodeName);
                if (File.Exists(bundled)) return bundled;
            }
            return fallback == null ? null : fallback();
        }

        // Bundled node.exe in the app folder first, then Node on PATH or in Program Files.
        internal static string FindNode(string appFolder)
        {
            return ChooseNode(appFolder, FindNode);
        }

        internal static string FindNode()
        {
            var found = FindOnPath("node", ".exe");
            if (found != null) return found;
            foreach (var folder in new[] { System.Environment.GetFolderPath(System.Environment.SpecialFolder.ProgramFiles), System.Environment.GetFolderPath(System.Environment.SpecialFolder.ProgramFilesX86) })
            {
                if (string.IsNullOrEmpty(folder)) continue;
                var candidate = Path.Combine(folder, "nodejs", "node.exe");
                if (File.Exists(candidate)) return candidate;
            }
            return null;
        }

        internal static IEnumerable<string> ExtraSearchFolders()
        {
            var home = System.Environment.GetFolderPath(System.Environment.SpecialFolder.UserProfile);
            var local = System.Environment.GetFolderPath(System.Environment.SpecialFolder.LocalApplicationData);
            return new[]
            {
                Path.Combine(home, ".local", "bin"),
                Path.Combine(System.Environment.GetFolderPath(System.Environment.SpecialFolder.ApplicationData), "npm"),
                Path.Combine(local, "agy", "bin"),
                Path.Combine(local, "Programs", "Ollama"),
                Path.Combine(local, "Microsoft", "WinGet", "Links"),
                Path.Combine(home, ".grok", "bin"),
            };
        }

        // Resolves several commands in one deduplicated pass over the PATH folders, the way cmd.exe finds them.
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

            var path = System.Environment.GetEnvironmentVariable("PATH") ?? "";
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
                Dictionary<string, string> filesByName;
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

        internal static string FindOnPath(string command, params string[] extensions)
        {
            string hit;
            return FindManyOnPath(new[] { command }, extensions).TryGetValue(command, out hit) ? hit : null;
        }

        internal static bool IsAbsoluteDirectory(string directory)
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
    }
}
