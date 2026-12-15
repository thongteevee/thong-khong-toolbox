using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

namespace Toolbox.Roundtable
{
    // Authenticated loopback RPC bridge owned by the C# Windows Toolbox app while Roundtable is running.
    // Allows the browser/Node webapp to delegate Windows CLI installation and interactive OAuth/terminal login
    // to the native Windows desktop process using a strict per-ID whitelist and a random per-session Bearer token.
    internal sealed class RoundtableHostBridge : IDisposable
    {
        internal sealed class CliSpec
        {
            public string Id;
            public string Name;
            public string Command;
            public string InstallCommand;
            public string LoginCommand;
            public bool ScriptInstaller;
            public string DocsUrl;
        }

        internal sealed class HostOutcome
        {
            public bool Ok;
            public string Error;
            public string Path;
            public List<string> Logs = new List<string>();
        }

        private static readonly Dictionary<string, CliSpec> Specs = BuildSpecs();

        private static Dictionary<string, CliSpec> BuildSpecs()
        {
            var list = new[]
            {
                new CliSpec { Id = "node", Name = "Node.js", Command = "node", DocsUrl = "https://nodejs.org/", InstallCommand = "winget install OpenJS.NodeJS.LTS --accept-package-agreements --accept-source-agreements" },
                new CliSpec { Id = "claude", Name = "Claude (Claude Code)", Command = "claude", DocsUrl = "https://docs.anthropic.com/en/docs/claude-code/setup", InstallCommand = "npm install -g @anthropic-ai/claude-code", LoginCommand = "claude" },
                new CliSpec { Id = "gpt", Name = "GPT (Codex CLI)", Command = "codex", DocsUrl = "https://developers.openai.com/codex/cli", InstallCommand = "npm install -g @openai/codex", LoginCommand = "codex login" },
                new CliSpec { Id = "gemini", Name = "Gemini (Antigravity CLI)", Command = "agy", ScriptInstaller = true, DocsUrl = "https://antigravity.google/docs/cli/install", InstallCommand = "irm https://antigravity.google/cli/install.ps1 | iex", LoginCommand = "agy" },
                new CliSpec { Id = "grok", Name = "Grok (Grok CLI)", Command = "grok", ScriptInstaller = true, DocsUrl = "https://x.ai/cli", InstallCommand = "irm https://x.ai/cli/install.ps1 | iex", LoginCommand = "grok" },
                new CliSpec { Id = "copilot", Name = "GitHub Copilot (Copilot CLI)", Command = "copilot", DocsUrl = "https://docs.github.com/en/copilot/get-started/cli-quickstart#installation", InstallCommand = "npm install -g @github/copilot", LoginCommand = "copilot" },
                new CliSpec { Id = "cursor", Name = "Cursor (Cursor Agent CLI)", Command = "cursor", ScriptInstaller = true, DocsUrl = "https://cursor.com/docs/cli/overview", InstallCommand = "irm 'https://cursor.com/install?win32=true' | iex", LoginCommand = "cursor agent login" },
                new CliSpec { Id = "ollama", Name = "Ollama (Free Local Models)", Command = "ollama", DocsUrl = "https://ollama.com/download/windows", InstallCommand = "winget install Ollama.Ollama --accept-package-agreements --accept-source-agreements", LoginCommand = "ollama pull llama3.2" },
                new CliSpec { Id = "opencode", Name = "OpenCode (Free Zen / Local)", Command = "opencode", DocsUrl = "https://opencode.ai/docs", InstallCommand = "npm install -g opencode-ai", LoginCommand = "opencode auth login" },
                new CliSpec { Id = "qwen", Name = "Qwen (Qwen Code CLI)", Command = "qwen", DocsUrl = "https://github.com/QwenLM/qwen-code", InstallCommand = "npm install -g @qwen-code/qwen-code@latest", LoginCommand = "qwen" },
                new CliSpec { Id = "kiro", Name = "Kiro (AWS Kiro CLI)", Command = "kiro-cli", ScriptInstaller = true, DocsUrl = "https://kiro.dev/docs/cli/", InstallCommand = "irm 'https://cli.kiro.dev/install.ps1' | iex", LoginCommand = "kiro-cli login" },
                new CliSpec { Id = "kilo", Name = "Kilo (Kilo Code CLI)", Command = "kilo", DocsUrl = "https://kilo.ai/docs/code-with-ai/platforms/cli", InstallCommand = "npm install -g @kilocode/cli", LoginCommand = "kilo" },
            };
            var map = new Dictionary<string, CliSpec>(StringComparer.OrdinalIgnoreCase);
            foreach (var item in list) map[item.Id] = item;
            return map;
        }

        private readonly Action<string> log;
        private readonly Func<CliSpec, Task<HostOutcome>> installer;
        private readonly Func<CliSpec, bool> loginStarter;
        private readonly TcpListener listener;
        private readonly CancellationTokenSource lifetime = new CancellationTokenSource();
        private volatile bool disposed;

        internal string Token { get; private set; }
        internal string BaseUrl { get; private set; }

        internal RoundtableHostBridge(Action<string> logger, Func<CliSpec, Task<HostOutcome>> customInstaller = null, Func<CliSpec, bool> customLogin = null)
        {
            log = logger ?? delegate { };
            installer = customInstaller ?? DefaultInstallAsync;
            loginStarter = customLogin ?? DefaultLaunchLogin;

            var bytes = new byte[24];
            using (var rng = new RNGCryptoServiceProvider()) rng.GetBytes(bytes);
            var sb = new StringBuilder(bytes.Length * 2);
            foreach (var b in bytes) sb.Append(b.ToString("x2"));
            Token = sb.ToString();

            listener = new TcpListener(IPAddress.Loopback, 0);
            listener.Start();
            BaseUrl = "http://127.0.0.1:" + ((IPEndPoint)listener.LocalEndpoint).Port;
            Task.Run(() => AcceptLoopAsync());
        }

        internal static bool TryGetSpec(string id, out CliSpec spec)
        {
            if (string.IsNullOrWhiteSpace(id)) { spec = null; return false; }
            return Specs.TryGetValue(id.Trim(), out spec);
        }

        private async Task AcceptLoopAsync()
        {
            while (!disposed && !lifetime.IsCancellationRequested)
            {
                TcpClient client;
                try { client = await listener.AcceptTcpClientAsync(); }
                catch { break; }
                var ignored = Task.Run(() => HandleClientAsync(client));
            }
        }

        private async Task HandleClientAsync(TcpClient client)
        {
            using (client)
            {
                try
                {
                    client.ReceiveTimeout = 10000;
                    client.SendTimeout = 10000;
                    var stream = client.GetStream();
                    var request = ReadHttpRequest(stream);
                    if (request == null) return;

                    if (!Authorized(request.Authorization))
                    {
                        WriteJson(stream, 401, "Unauthorized", new Dictionary<string, object> { { "ok", false }, { "error", "Unauthorized host bridge request." } });
                        return;
                    }

                    if (request.Method == "GET" && request.Path == "/tools") { HandleToolsGet(stream); return; }
                    if (request.Method == "POST" && (request.Path == "/install" || request.Path == "/login")) { await HandleToolPostAsync(stream, request); return; }
                    WriteJson(stream, 404, "Not Found", new Dictionary<string, object> { { "ok", false }, { "error", "Unknown endpoint." } });
                }
                catch (Exception error)
                {
                    log("Host bridge error: " + error.GetBaseException().Message);
                }
            }
        }

        private static void HandleToolsGet(NetworkStream stream)
        {
            RoundtableLauncher.RefreshProcessPath();
            // Optimization: resolve all non-node CLIs in one deduplicated directory sweep instead of 11 separate PATH loops.
            // Old: foreach pair -> RoundtableLauncher.FindOnPath(pair.Value.Command)
            var cliCommands = new List<string>();
            foreach (var pair in Specs) if (pair.Key != "node") cliCommands.Add(pair.Value.Command);
            var resolvedClis = RoundtableLauncher.FindManyOnPath(cliCommands);
            var map = new Dictionary<string, object>();
            foreach (var pair in Specs)
            {
                string cliPath;
                var found = pair.Key == "node" ? RoundtableLauncher.FindNode()
                    : (resolvedClis.TryGetValue(pair.Value.Command, out cliPath) ? cliPath : null);
                map[pair.Key] = new Dictionary<string, object> { { "installed", found != null }, { "path", found } };
            }
            WriteJson(stream, 200, "OK", new Dictionary<string, object> { { "ok", true }, { "tools", map } });
        }

        private async Task HandleToolPostAsync(NetworkStream stream, HttpRequestData request)
        {
            CliSpec spec;
            if (!TryGetSpec(ExtractId(request.Body), out spec))
            {
                WriteJson(stream, 400, "Bad Request", new Dictionary<string, object> { { "ok", false }, { "error", "Unknown CLI tool id." } });
                return;
            }
            if (request.Path == "/install")
            {
                if (spec.ScriptInstaller && !ExtractBool(request.Body, "confirmScript"))
                {
                    WriteJson(stream, 400, "Bad Request", new Dictionary<string, object> { { "ok", false }, { "error", spec.Name + " uses a remote PowerShell script (" + spec.DocsUrl + ") and requires confirmScript: true." } });
                    return;
                }
                var outcome = await installer(spec);
                WriteJson(stream, outcome.Ok ? 200 : 500, outcome.Ok ? "OK" : "Internal Server Error", new Dictionary<string, object>
                {
                    { "ok", outcome.Ok },
                    { "id", spec.Id },
                    { "path", outcome.Path },
                    { "logs", outcome.Logs },
                    { "error", outcome.Error }
                });
                return;
            }
            if (string.IsNullOrWhiteSpace(spec.LoginCommand))
            {
                WriteJson(stream, 400, "Bad Request", new Dictionary<string, object> { { "ok", false }, { "error", "Tool does not require login." } });
                return;
            }
            var launched = loginStarter(spec);
            WriteJson(stream, 200, "OK", new Dictionary<string, object> { { "ok", launched }, { "id", spec.Id }, { "launched", launched }, { "command", spec.LoginCommand } });
        }

        private async Task<HostOutcome> DefaultInstallAsync(CliSpec spec)
        {
            var outcome = new HostOutcome();
            log("Installing " + spec.Name + " via Windows host…");
            var script = RoundtableLauncher.BuildInstallScript(spec.InstallCommand);
            var code = await RoundtableLauncher.RunPowerShellAsync(script, line => { outcome.Logs.Add(line); log(line); }, lifetime.Token);
            outcome.Path = spec.Id == "node" ? RoundtableLauncher.FindNode() : RoundtableLauncher.FindOnPath(spec.Command);
            outcome.Ok = code == 0;
            if (!outcome.Ok) outcome.Error = code == RoundtableLauncher.NoNodeExitCode ? RoundtableLauncher.NoNodeHelp : spec.Name + " install exited with code " + code + ".";
            return outcome;
        }

        private bool DefaultLaunchLogin(CliSpec spec)
        {
            RoundtableLauncher.RefreshProcessPath();
            var extras = RoundtableLauncher.BuildExtraPathString();
            var script = "$env:PATH = '" + extras.Replace("'", "''") + "' + [IO.Path]::PathSeparator + $env:PATH\n"
                + "Write-Host 'Roundtable sign-in for " + spec.Name.Replace("'", "''") + "' -ForegroundColor Cyan\n"
                + spec.LoginCommand + "\n";
            var encoded = RoundtableLauncher.EncodePowerShell(script);
            Process.Start(new ProcessStartInfo("powershell.exe", "-NoProfile -NoExit -ExecutionPolicy Bypass -EncodedCommand " + encoded)
            {
                UseShellExecute = true,
            });
            log("Opened Windows login terminal for " + spec.Name + ".");
            return true;
        }

        private bool Authorized(string header)
        {
            if (string.IsNullOrEmpty(header) || !header.StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase)) return false;
            var candidate = header.Substring("Bearer ".Length).Trim();
            if (candidate.Length != Token.Length) return false;
            int diff = 0;
            for (int i = 0; i < Token.Length; i++) diff |= candidate[i] ^ Token[i];
            return diff == 0;
        }

        private static string ExtractId(string body)
        {
            if (string.IsNullOrWhiteSpace(body)) return null;
            var obj = LocalData.Json().DeserializeObject(body) as Dictionary<string, object>;
            object raw;
            return obj != null && obj.TryGetValue("id", out raw) ? Convert.ToString(raw) : null;
        }

        private static bool ExtractBool(string body, string key)
        {
            if (string.IsNullOrWhiteSpace(body)) return false;
            var obj = LocalData.Json().DeserializeObject(body) as Dictionary<string, object>;
            object raw;
            return obj != null && obj.TryGetValue(key, out raw) && raw is bool && (bool)raw;
        }

        private sealed class HttpRequestData
        {
            public string Method;
            public string Path;
            public string Authorization;
            public string Body;
        }

        private static HttpRequestData ReadHttpRequest(NetworkStream stream)
        {
            var headerBytes = new MemoryStream();
            var buf = new byte[1];
            int match = 0;
            while (headerBytes.Length < 16384 && stream.Read(buf, 0, 1) == 1)
            {
                headerBytes.WriteByte(buf[0]);
                if ((match == 0 || match == 2) && buf[0] == '\r') match++;
                else if ((match == 1 || match == 3) && buf[0] == '\n') match++;
                else match = buf[0] == '\r' ? 1 : 0;
                if (match == 4) break;
            }
            if (match != 4) return null;
            var rawHeaders = Encoding.UTF8.GetString(headerBytes.ToArray());
            var lines = rawHeaders.Split(new[] { "\r\n" }, StringSplitOptions.RemoveEmptyEntries);
            if (lines.Length == 0) return null;
            var parts = lines[0].Split(' ');
            if (parts.Length < 2) return null;
            int contentLength = 0;
            string auth = null;
            for (int i = 1; i < lines.Length; i++)
            {
                var colon = lines[i].IndexOf(':');
                if (colon <= 0) continue;
                var name = lines[i].Substring(0, colon).Trim();
                var value = lines[i].Substring(colon + 1).Trim();
                if (string.Equals(name, "Authorization", StringComparison.OrdinalIgnoreCase)) auth = value;
                else if (string.Equals(name, "Content-Length", StringComparison.OrdinalIgnoreCase)) int.TryParse(value, out contentLength);
            }
            if (contentLength < 0 || contentLength > 65536) return null;
            var body = "";
            if (contentLength > 0)
            {
                var bodyBytes = new byte[contentLength];
                int read = 0;
                while (read < contentLength)
                {
                    int n = stream.Read(bodyBytes, read, contentLength - read);
                    if (n <= 0) break;
                    read += n;
                }
                body = Encoding.UTF8.GetString(bodyBytes, 0, read);
            }
            return new HttpRequestData { Method = parts[0].ToUpperInvariant(), Path = parts[1].Split('?')[0], Authorization = auth, Body = body };
        }

        private static void WriteJson(NetworkStream stream, int code, string reason, object payload)
        {
            var body = Encoding.UTF8.GetBytes(LocalData.Json().Serialize(payload));
            var head = Encoding.ASCII.GetBytes("HTTP/1.1 " + code + " " + reason + "\r\nContent-Type: application/json\r\nContent-Length: " + body.Length + "\r\nConnection: close\r\n\r\n");
            stream.Write(head, 0, head.Length);
            stream.Write(body, 0, body.Length);
            stream.Flush();
        }

        public void Dispose()
        {
            if (disposed) return;
            disposed = true;
            lifetime.Cancel();
            try { listener.Stop(); } catch { }
            lifetime.Dispose();
        }
    }
}
