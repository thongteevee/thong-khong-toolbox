using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Roundtable.Desktop;

namespace Roundtable.Desktop.Tests
{
    internal static class Program
    {
        private const string FixturePrefix = "RoundtableDesktopTests-";

        public static int Main(string[] args)
        {
            var tests = new List<(string Name, Action Run)>
            {
                ("TryParseVersion", TestTryParseVersion),
                ("NormalizeAndIsNewer", TestNormalizeAndIsNewer),
                ("IsCheckDue", TestIsCheckDue),
                ("Sha256HexKnownVector", TestSha256HexKnownVector),
                ("ExpectedHash", TestExpectedHash),
                ("HashMatchesWithFixtures", TestHashMatchesWithFixtures),
                ("IsDownloadUrl", TestIsDownloadUrl),
                ("PickLatest", TestPickLatest),
                ("UpdateCheckStampSingleFile", TestUpdateCheckStampSingleFile),
                ("ChooseNodeBundledFirst", TestChooseNodeBundledFirst),
            };

            var passed = 0;
            var failed = 0;
            foreach (var test in tests)
            {
                try
                {
                    test.Run();
                    passed++;
                    Console.WriteLine("PASS " + test.Name);
                }
                catch (Exception ex)
                {
                    failed++;
                    Console.WriteLine("FAIL " + test.Name + ": " + ex.Message);
                }
            }

            Console.WriteLine(string.Format(CultureInfo.InvariantCulture, "Summary: {0} passed, {1} failed", passed, failed));
            return failed > 0 ? 1 : 0;
        }

        private static void Check(bool condition, string message)
        {
            if (!condition)
            {
                throw new InvalidOperationException(message);
            }
        }

        private static void TestTryParseVersion()
        {
            Check(UpdateMath.TryParseVersion("1.2.3", out var v1) && v1 == new Version(1, 2, 3), "1.2.3 should parse to 1.2.3");
            Check(UpdateMath.TryParseVersion("v1.2.3", out var v2) && v2 == new Version(1, 2, 3), "v1.2.3 should parse to 1.2.3");
            Check(UpdateMath.TryParseVersion("0.0.0", out var v3) && v3 == new Version(0, 0, 0), "0.0.0 should parse to 0.0.0");
            Check(UpdateMath.TryParseVersion("1.10.25", out var v4) && v4 == new Version(1, 10, 25), "1.10.25 should parse to 1.10.25");

            string?[] invalid = { "1.2", "1.2.3.4", "1.2.3-beta", "V1.2.3", "v", "1.x.3", "", null, " 1.2.3", "1.2.3 ", "1..3" };
            foreach (var text in invalid)
            {
                Check(!UpdateMath.TryParseVersion(text, out _), "Expected rejection for version text: " + (text ?? "<null>"));
            }
        }

        private static void TestNormalizeAndIsNewer()
        {
            Check(UpdateMath.Normalize(new Version(1, 2)) == new Version(1, 2, 0), "Normalize should convert Build -1 to 0");
            Check(UpdateMath.Normalize(new Version(1, 2, 3, 4)) == new Version(1, 2, 3), "Normalize should drop Revision");

            Check(UpdateMath.IsNewer(new Version(1, 10, 0), new Version(1, 9, 0)), "1.10.0 should be newer than 1.9.0");
            Check(UpdateMath.IsNewer(new Version(2, 0, 0), new Version(1, 99, 99)), "2.0.0 should be newer than 1.99.99");
            Check(!UpdateMath.IsNewer(new Version(1, 2, 3), new Version(1, 2, 3, 0)), "1.2.3 should not be newer than 1.2.3.0");
            Check(!UpdateMath.IsNewer(new Version(1, 2, 3, 9), new Version(1, 2, 3)), "1.2.3.9 should not be newer than 1.2.3");
            Check(!UpdateMath.IsNewer(new Version(1, 2, 3), new Version(1, 2, 3)), "Equal versions should not be newer");
            Check(!UpdateMath.IsNewer(new Version(1, 2, 2), new Version(1, 2, 3)), "Older version should not be newer");
            Check(!UpdateMath.IsNewer(new Version(1, 2, 0), new Version(1, 2)), "1.2.0 should equal normalized 1.2");
        }

        private static void TestIsCheckDue()
        {
            var now = new DateTimeOffset(2026, 6, 1, 12, 0, 0, TimeSpan.Zero);
            Check(UpdateMath.IsCheckDue(null, now), "Null lastCheck should be due");
            Check(UpdateMath.IsCheckDue(now.AddHours(-24), now), "Exactly 24h ago should be due");
            Check(UpdateMath.IsCheckDue(now.AddHours(-25), now), "More than 24h ago should be due");
            Check(!UpdateMath.IsCheckDue(now.AddHours(-23).AddMinutes(-59), now), "23h59m ago should not be due");
            Check(!UpdateMath.IsCheckDue(now, now), "Same timestamp should not be due");
            Check(UpdateMath.IsCheckDue(now.AddMinutes(5), now), "Future lastCheck (clock moved back) should be due");
        }

        private static void TestSha256HexKnownVector()
        {
            using var stream = new MemoryStream(Encoding.ASCII.GetBytes("abc"));
            var actual = UpdateMath.Sha256Hex(stream);
            Check(actual == "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", "SHA-256 of 'abc' mismatch: " + actual);
        }

        private static void TestExpectedHash()
        {
            var lower = new string('a', 64);
            var upper = new string('B', 64);
            var other1 = new string('1', 64);
            var other2 = new string('2', 64);

            var validSums = other1 + "  ThongKhongToolbox.exe\r\n"
                          + lower + "  " + UpdateMath.SetupName + "\r\n"
                          + other2 + "  ThongKhongToolboxSetup.exe\r\n";
            Check(UpdateMath.ExpectedHash(validSums, UpdateMath.SetupName) == lower, "Expected valid two-space hash line to match");

            var binaryMarkerSums = upper + " *" + UpdateMath.SetupName + "\n";
            Check(UpdateMath.ExpectedHash(binaryMarkerSums, UpdateMath.SetupName) == upper.ToLowerInvariant(), "Expected '*' binary marker and uppercase hex to normalize to lowercase");

            var missingSums = other1 + "  ThongKhongToolbox.exe\n" + other2 + "  ThongKhongToolboxSetup.exe\n";
            Check(UpdateMath.ExpectedHash(missingSums, UpdateMath.SetupName) == null, "Missing target line should return null");

            var duplicateSums = lower + "  " + UpdateMath.SetupName + "\n" + upper + "  " + UpdateMath.SetupName + "\n";
            Check(UpdateMath.ExpectedHash(duplicateSums, UpdateMath.SetupName) == null, "Duplicate target line should return null");

            var wrongCaseNameSums = lower + "  roundtablesetup.exe\n";
            Check(UpdateMath.ExpectedHash(wrongCaseNameSums, UpdateMath.SetupName) == null, "Wrong-case filename should return null");

            var shortHashSums = new string('a', 63) + "  " + UpdateMath.SetupName + "\n";
            Check(UpdateMath.ExpectedHash(shortHashSums, UpdateMath.SetupName) == null, "63-char hash should return null");

            var longHashSums = new string('a', 65) + "  " + UpdateMath.SetupName + "\n";
            Check(UpdateMath.ExpectedHash(longHashSums, UpdateMath.SetupName) == null, "65-char hash should return null");

            var nonHexHashSums = "g" + new string('a', 63) + "  " + UpdateMath.SetupName + "\n";
            Check(UpdateMath.ExpectedHash(nonHexHashSums, UpdateMath.SetupName) == null, "Non-hex character in hash should return null");

            Check(UpdateMath.ExpectedHash("", UpdateMath.SetupName) == null, "Empty sums should return null");
            Check(UpdateMath.ExpectedHash(null, UpdateMath.SetupName) == null, "Null sums should return null");
        }

        private static void TestHashMatchesWithFixtures()
        {
            var tempRoot = Path.GetFullPath(Path.GetTempPath());
            var normalizedTempRoot = tempRoot.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar) + Path.DirectorySeparatorChar;
            var expectedPrefix = normalizedTempRoot + FixturePrefix;
            var fixtureDir = Path.GetFullPath(Path.Combine(
                tempRoot,
                FixturePrefix + DateTime.UtcNow.ToString("yyyyMMdd-HHmmss", CultureInfo.InvariantCulture) + "-" + Guid.NewGuid().ToString("N")));

            if (Directory.Exists(fixtureDir))
            {
                throw new IOException("Refusing to reuse existing fixture directory: " + fixtureDir);
            }

            var createdFiles = new List<string>();
            Directory.CreateDirectory(fixtureDir);

            try
            {
                var setupBytes = new byte[1024];
                for (var i = 0; i < setupBytes.Length; i++)
                {
                    setupBytes[i] = (byte)((i * 31 + 7) & 0xFF);
                }

                var setupPath = Path.Combine(fixtureDir, UpdateMath.SetupName);
                WriteNewFile(setupPath, setupBytes, createdFiles);

                var tamperedBytes = (byte[])setupBytes.Clone();
                tamperedBytes[0] ^= 0xFF;
                var tamperedPath = Path.Combine(fixtureDir, "RoundtableSetup.tampered.exe");
                WriteNewFile(tamperedPath, tamperedBytes, createdFiles);

                var setupHash = Convert.ToHexString(SHA256.HashData(setupBytes)).ToLowerInvariant();
                var toolboxPortableHash = new string('1', 64);
                var toolboxSetupHash = new string('2', 64);

                var sumsContent = toolboxPortableHash + "  ThongKhongToolbox.exe\n"
                                + toolboxSetupHash + "  ThongKhongToolboxSetup.exe\n"
                                + setupHash + "  " + UpdateMath.SetupName + "\n";
                var sumsPath = Path.Combine(fixtureDir, UpdateMath.SumsName);
                WriteNewFile(sumsPath, Encoding.ASCII.GetBytes(sumsContent), createdFiles);

                var missingSumsContent = toolboxPortableHash + "  ThongKhongToolbox.exe\n"
                                       + toolboxSetupHash + "  ThongKhongToolboxSetup.exe\n";
                var missingSumsPath = Path.Combine(fixtureDir, "SHA256SUMS.missing.txt");
                WriteNewFile(missingSumsPath, Encoding.ASCII.GetBytes(missingSumsContent), createdFiles);

                var sums = File.ReadAllText(sumsPath, Encoding.ASCII);
                var missingSums = File.ReadAllText(missingSumsPath, Encoding.ASCII);

                using (var fs = File.OpenRead(setupPath))
                {
                    Check(UpdateMath.HashMatches(fs, sums, UpdateMath.SetupName), "Matching fixture file should pass HashMatches");
                }

                using (var fs = File.OpenRead(tamperedPath))
                {
                    Check(!UpdateMath.HashMatches(fs, sums, UpdateMath.SetupName), "Tampered fixture file (one byte flipped) must fail HashMatches");
                }

                Check(UpdateMath.ExpectedHash(missingSums, UpdateMath.SetupName) == null, "Sums without RoundtableSetup.exe must return null ExpectedHash");
                using (var fs = File.OpenRead(setupPath))
                {
                    Check(!UpdateMath.HashMatches(fs, missingSums, UpdateMath.SetupName), "Missing hash line must fail HashMatches even for valid file");
                }

                var duplicateSums = sums + setupHash + "  " + UpdateMath.SetupName + "\n";
                using (var fs = File.OpenRead(setupPath))
                {
                    Check(!UpdateMath.HashMatches(fs, duplicateSums, UpdateMath.SetupName), "Duplicate hash line must fail HashMatches");
                }

                var uppercaseSums = setupHash.ToUpperInvariant() + "  " + UpdateMath.SetupName + "\n";
                using (var fs = File.OpenRead(setupPath))
                {
                    Check(UpdateMath.HashMatches(fs, uppercaseSums, UpdateMath.SetupName), "Uppercase hash line should still pass HashMatches");
                }

                var shortSums = setupHash.Substring(0, 63) + "  " + UpdateMath.SetupName + "\n";
                using (var fs = File.OpenRead(setupPath))
                {
                    Check(!UpdateMath.HashMatches(fs, shortSums, UpdateMath.SetupName), "Wrong-length hash line must fail HashMatches");
                }

                var nonHexSums = "z" + setupHash.Substring(1) + "  " + UpdateMath.SetupName + "\n";
                using (var fs = File.OpenRead(setupPath))
                {
                    Check(!UpdateMath.HashMatches(fs, nonHexSums, UpdateMath.SetupName), "Non-hex hash line must fail HashMatches");
                }

                var wrongCaseNameSums = setupHash + "  roundtablesetup.exe\n";
                Check(UpdateMath.ExpectedHash(wrongCaseNameSums, UpdateMath.SetupName) == null, "Wrong-case filename line must return null");
                using (var fs = File.OpenRead(setupPath))
                {
                    Check(!UpdateMath.HashMatches(fs, wrongCaseNameSums, UpdateMath.SetupName), "Wrong-case filename line must fail HashMatches");
                }

                using (var fs = File.OpenRead(setupPath))
                {
                    Check(!UpdateMath.HashMatches(fs, "", UpdateMath.SetupName), "Empty sums must fail HashMatches");
                }

                using (var fs = File.OpenRead(setupPath))
                {
                    Check(!UpdateMath.HashMatches(fs, null, UpdateMath.SetupName), "Null sums must fail HashMatches");
                }
            }
            finally
            {
                var fullFixtureDir = Path.GetFullPath(fixtureDir);
                if (fullFixtureDir.StartsWith(expectedPrefix, StringComparison.OrdinalIgnoreCase))
                {
                    var dirPrefix = fullFixtureDir.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar) + Path.DirectorySeparatorChar;
                    foreach (var file in createdFiles)
                    {
                        var fullFile = Path.GetFullPath(file);
                        if (fullFile.StartsWith(dirPrefix, StringComparison.OrdinalIgnoreCase) && File.Exists(fullFile))
                        {
                            try
                            {
                                File.Delete(fullFile);
                            }
                            catch (IOException)
                            {
                            }
                            catch (UnauthorizedAccessException)
                            {
                            }
                        }
                    }

                    if (Directory.Exists(fullFixtureDir))
                    {
                        try
                        {
                            Directory.Delete(fullFixtureDir, recursive: false);
                        }
                        catch (IOException)
                        {
                        }
                        catch (UnauthorizedAccessException)
                        {
                        }
                    }
                }
            }
        }

        // update-check.json is the only file Save writes; it is overwritten in place, old per-check stamps are
        // read once for the newest time and left byte-for-byte untouched. Runs only in a new fixture folder.
        private static void TestUpdateCheckStampSingleFile()
        {
            var tempRoot = Path.GetFullPath(Path.GetTempPath());
            var normalizedTempRoot = tempRoot.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar) + Path.DirectorySeparatorChar;
            var expectedPrefix = normalizedTempRoot + FixturePrefix;
            var fixtureDir = Path.GetFullPath(Path.Combine(
                tempRoot,
                FixturePrefix + "stamp-" + DateTime.UtcNow.ToString("yyyyMMdd-HHmmss", CultureInfo.InvariantCulture) + "-" + Guid.NewGuid().ToString("N")));
            if (Directory.Exists(fixtureDir))
            {
                throw new IOException("Refusing to reuse existing fixture directory: " + fixtureDir);
            }

            var createdFiles = new List<string>();
            Directory.CreateDirectory(fixtureDir);
            var stampPath = Path.Combine(fixtureDir, UpdateCheckStamp.FileName);
            createdFiles.Add(stampPath); // written by Save below, inside this fixture only

            try
            {
                var now = new DateTimeOffset(2026, 6, 1, 12, 0, 0, TimeSpan.Zero);
                var oldNewest = now.AddHours(-3);
                var oldA = Path.Combine(fixtureDir, "update-check-0638800000000000000-" + new string('a', 32) + ".json");
                var oldB = Path.Combine(fixtureDir, "update-check-0638800000000000001-" + new string('b', 32) + ".json");
                var oldFuture = Path.Combine(fixtureDir, "update-check-0638800000000000002-" + new string('c', 32) + ".json");
                var oldABytes = Encoding.UTF8.GetBytes("{\"lastCheck\":\"" + now.AddDays(-2).ToString("o", CultureInfo.InvariantCulture) + "\"}");
                var oldBBytes = Encoding.UTF8.GetBytes("{\"lastCheck\":\"" + oldNewest.ToString("o", CultureInfo.InvariantCulture) + "\"}");
                var oldFutureBytes = Encoding.UTF8.GetBytes("{\"lastCheck\":\"" + DateTimeOffset.Now.AddYears(5).ToString("o", CultureInfo.InvariantCulture) + "\"}");
                WriteNewFile(oldA, oldABytes, createdFiles);
                WriteNewFile(oldB, oldBBytes, createdFiles);
                WriteNewFile(oldFuture, oldFutureBytes, createdFiles);

                var first = UpdateCheckStamp.Load(fixtureDir, now);
                Check(first == oldNewest, "Load should return the newest old stamp, skipping the future-dated one: " + first);

                var saved1 = now.AddMinutes(-30);
                Check(UpdateCheckStamp.Save(fixtureDir, saved1), "First Save should succeed");
                Check(File.Exists(stampPath), "Save should write update-check.json");
                Check(UpdateCheckStamp.Load(fixtureDir, now) == saved1, "Load should return the newer saved time");

                var saved2 = now.AddMinutes(-5);
                Check(UpdateCheckStamp.Save(fixtureDir, saved2), "Second Save should succeed");
                Check(UpdateCheckStamp.Load(fixtureDir, now) == saved2, "Second Save should overwrite update-check.json in place");

                // A future-dated update-check.json (clock moved back) can't outrank the old stamps.
                Check(UpdateCheckStamp.Save(fixtureDir, now.AddDays(1)), "Future Save should succeed");
                Check(UpdateCheckStamp.Load(fixtureDir, now) == oldNewest, "Future-dated update-check.json should be ignored");

                // Old stamps were read once: a stamp added later is not picked up in this run.
                var lateOld = Path.Combine(fixtureDir, "update-check-0638800000000000003-" + new string('d', 32) + ".json");
                WriteNewFile(lateOld, Encoding.UTF8.GetBytes("{\"lastCheck\":\"" + now.AddMinutes(-1).ToString("o", CultureInfo.InvariantCulture) + "\"}"), createdFiles);
                Check(UpdateCheckStamp.Load(fixtureDir, now) == oldNewest, "Old stamps should be read only once per folder");

                var files = Directory.GetFiles(fixtureDir);
                Check(files.Length == 5, "Only update-check.json plus the 4 fixture stamps should exist (no temp or new stamp files), found " + files.Length);
                Check(Convert.ToHexString(File.ReadAllBytes(oldA)) == Convert.ToHexString(oldABytes), "Old stamp A must be untouched");
                Check(Convert.ToHexString(File.ReadAllBytes(oldB)) == Convert.ToHexString(oldBBytes), "Old stamp B must be untouched");
                Check(Convert.ToHexString(File.ReadAllBytes(oldFuture)) == Convert.ToHexString(oldFutureBytes), "Future old stamp must be untouched");
            }
            finally
            {
                var fullFixtureDir = Path.GetFullPath(fixtureDir);
                if (fullFixtureDir.StartsWith(expectedPrefix, StringComparison.OrdinalIgnoreCase))
                {
                    var dirPrefix = fullFixtureDir.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar) + Path.DirectorySeparatorChar;
                    foreach (var file in createdFiles)
                    {
                        var fullFile = Path.GetFullPath(file);
                        if (fullFile.StartsWith(dirPrefix, StringComparison.OrdinalIgnoreCase) && File.Exists(fullFile))
                        {
                            try { File.Delete(fullFile); }
                            catch (IOException) { }
                            catch (UnauthorizedAccessException) { }
                        }
                    }
                    if (Directory.Exists(fullFixtureDir))
                    {
                        // Non-recursive: anything unexpected left behind keeps the folder (and is preserved).
                        try { Directory.Delete(fullFixtureDir, recursive: false); }
                        catch (IOException) { }
                        catch (UnauthorizedAccessException) { }
                    }
                }
            }
        }

        // Bundled node.exe in the app folder wins; otherwise the PATH fallback is used. Runs only in a new fixture folder.
        private static void TestChooseNodeBundledFirst()
        {
            const string nodePrefix = "RoundtableNodeChecks-";
            var tempRoot = Path.GetFullPath(Path.GetTempPath());
            var expectedPrefix = tempRoot.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar) + Path.DirectorySeparatorChar + nodePrefix;
            var withNode = Path.GetFullPath(Path.Combine(tempRoot, nodePrefix + Guid.NewGuid().ToString("N")));
            if (Directory.Exists(withNode))
            {
                throw new IOException("Refusing to reuse existing fixture directory: " + withNode);
            }

            var createdFiles = new List<string>();
            var createdDirs = new List<string>();
            Directory.CreateDirectory(withNode);
            createdDirs.Add(withNode);
            const string fakePathNode = @"C:\fake\node.exe";

            try
            {
                var bundled = Path.Combine(withNode, Toolbox.Roundtable.RoundtableServer.BundledNodeName);
                WriteNewFile(bundled, new byte[] { 0x4D, 0x5A, 0x00, 0x00 }, createdFiles);

                // (a) Bundled node.exe exists: it is returned and the fallback is never called.
                var calls = 0;
                var chosen = Toolbox.Roundtable.RoundtableServer.ChooseNode(withNode, () => { calls++; return fakePathNode; });
                Check(chosen == bundled, "Bundled node.exe should win, got: " + (chosen ?? "<null>"));
                Check(calls == 0, "Fallback must not run when bundled node.exe exists, ran " + calls + " time(s)");

                // (b) No node.exe: the fallback's answer is returned.
                var empty = Path.Combine(withNode, "empty");
                Directory.CreateDirectory(empty);
                createdDirs.Add(empty);
                calls = 0;
                chosen = Toolbox.Roundtable.RoundtableServer.ChooseNode(empty, () => { calls++; return fakePathNode; });
                Check(chosen == fakePathNode, "Without bundled node.exe the fallback should be used, got: " + (chosen ?? "<null>"));
                Check(calls == 1, "Fallback should run exactly once, ran " + calls + " time(s)");

                // (c) No node.exe and the fallback finds nothing: null.
                chosen = Toolbox.Roundtable.RoundtableServer.ChooseNode(empty, () => null!);
                Check(chosen == null, "No bundled node and no fallback result should give null, got: " + chosen);
                Check(Toolbox.Roundtable.RoundtableServer.ChooseNode(empty, null!) == null, "Null fallback should give null");

                // (d) Null or empty app folder: the fallback is used.
                Check(Toolbox.Roundtable.RoundtableServer.ChooseNode(null!, () => fakePathNode) == fakePathNode, "Null app folder should use the fallback");
                Check(Toolbox.Roundtable.RoundtableServer.ChooseNode("", () => fakePathNode) == fakePathNode, "Empty app folder should use the fallback");

                // (e) A folder named node.exe is not a bundled node.
                var dirNode = Path.Combine(withNode, "dirnode");
                Directory.CreateDirectory(dirNode);
                createdDirs.Add(dirNode);
                var fakeNodeDir = Path.Combine(dirNode, Toolbox.Roundtable.RoundtableServer.BundledNodeName);
                Directory.CreateDirectory(fakeNodeDir);
                createdDirs.Add(fakeNodeDir);
                calls = 0;
                chosen = Toolbox.Roundtable.RoundtableServer.ChooseNode(dirNode, () => { calls++; return fakePathNode; });
                Check(chosen == fakePathNode && calls == 1, "A folder named node.exe must not count as bundled node, got: " + (chosen ?? "<null>"));
            }
            finally
            {
                // Delete only what this run created, inside the fixture folder it made; anything else is preserved.
                var fullFixtureDir = Path.GetFullPath(withNode);
                if (fullFixtureDir.StartsWith(expectedPrefix, StringComparison.OrdinalIgnoreCase))
                {
                    var dirPrefix = fullFixtureDir.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar) + Path.DirectorySeparatorChar;
                    foreach (var file in createdFiles)
                    {
                        var fullFile = Path.GetFullPath(file);
                        if (fullFile.StartsWith(dirPrefix, StringComparison.OrdinalIgnoreCase) && File.Exists(fullFile))
                        {
                            try { File.Delete(fullFile); }
                            catch (IOException) { }
                            catch (UnauthorizedAccessException) { }
                        }
                    }
                    for (var i = createdDirs.Count - 1; i >= 0; i--)
                    {
                        var fullDir = Path.GetFullPath(createdDirs[i]);
                        var inside = string.Equals(fullDir, fullFixtureDir, StringComparison.OrdinalIgnoreCase)
                                     || fullDir.StartsWith(dirPrefix, StringComparison.OrdinalIgnoreCase);
                        if (inside && Directory.Exists(fullDir))
                        {
                            // Non-recursive: anything unexpected left behind keeps the folder.
                            try { Directory.Delete(fullDir, recursive: false); }
                            catch (IOException) { }
                            catch (UnauthorizedAccessException) { }
                        }
                    }
                }
            }
        }

        private static void WriteNewFile(string path, byte[] bytes, List<string> createdFiles)
        {
            using (var stream = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                stream.Write(bytes, 0, bytes.Length);
            }
            createdFiles.Add(path);
        }

        private static void TestIsDownloadUrl()
        {
            const string tag = "v1.2.3";
            Check(UpdateMath.IsDownloadUrl(UpdateMath.DownloadPrefix + tag + "/" + UpdateMath.SetupName, tag),
                "Plain valid download URL should pass IsDownloadUrl");

            string?[] invalidUrls =
            {
                null,
                UpdateMath.DownloadPrefix + tag + "/../x.exe",
                UpdateMath.DownloadPrefix + tag + "/%2e%2e/x",
                UpdateMath.DownloadPrefix + tag + "/a/b.exe",
                UpdateMath.DownloadPrefix + tag + "/" + UpdateMath.SetupName + "?q=1",
                UpdateMath.DownloadPrefix + tag + "/" + UpdateMath.SetupName + "#frag",
                "http://github.com/thongteevee/thong-khong-toolbox/releases/download/" + tag + "/" + UpdateMath.SetupName,
                UpdateMath.DownloadPrefix + tag + "/",
                UpdateMath.DownloadPrefix + tag + "/..",
                UpdateMath.DownloadPrefix + "v1.2.4/" + UpdateMath.SetupName,
            };
            foreach (var url in invalidUrls)
            {
                Check(!UpdateMath.IsDownloadUrl(url, tag), "Expected IsDownloadUrl rejection for: " + (url ?? "<null>"));
            }

            Check(!UpdateMath.IsDownloadUrl(UpdateMath.DownloadPrefix + "v1.2.3-rc1/" + UpdateMath.SetupName, "v1.2.3-rc1"),
                "Unparseable tag should fail IsDownloadUrl");
        }

        private static void TestPickLatest()
        {
            var r120 = ReleaseObj("v1.2.0", false, false, "Older release",
                (UpdateMath.SetupName, UpdateMath.DownloadPrefix + "v1.2.0/" + UpdateMath.SetupName),
                (UpdateMath.SumsName, UpdateMath.DownloadPrefix + "v1.2.0/" + UpdateMath.SumsName));
            var r1100 = ReleaseObj("v1.10.0", false, false, "  Newest release  ",
                (UpdateMath.SetupName, UpdateMath.DownloadPrefix + "v1.10.0/" + UpdateMath.SetupName),
                (UpdateMath.SumsName, UpdateMath.DownloadPrefix + "v1.10.0/" + UpdateMath.SumsName));

            var pickedAsc = UpdateMath.PickLatest(JsonSerializer.Serialize(new[] { r120, r1100 }));
            Check(pickedAsc != null && pickedAsc.Version == new Version(1, 10, 0), "Newest valid release should win (older listed first)");
            Check(pickedAsc!.Tag == "v1.10.0", "Picked Tag should be v1.10.0");
            Check(pickedAsc.Notes == "Newest release", "Notes should be trimmed");
            Check(pickedAsc.SetupUrl == UpdateMath.DownloadPrefix + "v1.10.0/" + UpdateMath.SetupName, "SetupUrl mismatch");
            Check(pickedAsc.SumsUrl == UpdateMath.DownloadPrefix + "v1.10.0/" + UpdateMath.SumsName, "SumsUrl mismatch");
            Check(pickedAsc.CanVerify, "Release with valid SHA256SUMS.txt should have CanVerify == true");

            var pickedDesc = UpdateMath.PickLatest(JsonSerializer.Serialize(new[] { r1100, r120 }));
            Check(pickedDesc != null && pickedDesc.Version == new Version(1, 10, 0), "Newest valid release should win (newer listed first)");

            // Newer release missing RoundtableSetup.exe is skipped in favor of older valid one.
            var r200NoSetup = ReleaseObj("v2.0.0", false, false, "No setup",
                (UpdateMath.SumsName, UpdateMath.DownloadPrefix + "v2.0.0/" + UpdateMath.SumsName));
            var pickedFallback = UpdateMath.PickLatest(JsonSerializer.Serialize(new[] { r200NoSetup, r120 }));
            Check(pickedFallback != null && pickedFallback.Version == new Version(1, 2, 0), "Newer release missing setup should be skipped");

            // Release with setup but missing SHA256SUMS.txt is still picked (with SumsUrl == null and CanVerify == false)
            // and wins over older verifiable releases so the user isn't told they are up to date.
            var r300NoSums = ReleaseObj("v3.0.0", false, false, "No sums",
                (UpdateMath.SetupName, UpdateMath.DownloadPrefix + "v3.0.0/" + UpdateMath.SetupName));
            var pickedNoSumsOnly = UpdateMath.PickLatest(JsonSerializer.Serialize(new[] { r300NoSums }));
            Check(pickedNoSumsOnly != null && pickedNoSumsOnly.Version == new Version(3, 0, 0), "Release missing SHA256SUMS.txt should still be picked");
            Check(pickedNoSumsOnly!.SumsUrl == null, "Release missing SHA256SUMS.txt must have SumsUrl == null");
            Check(!pickedNoSumsOnly.CanVerify, "Release missing SHA256SUMS.txt must have CanVerify == false");

            var pickedNoSumsOverOlder = UpdateMath.PickLatest(JsonSerializer.Serialize(new[] { r300NoSums, r120 }));
            Check(pickedNoSumsOverOlder != null && pickedNoSumsOverOlder.Version == new Version(3, 0, 0), "Newer release without SHA256SUMS.txt must win over older release");
            Check(pickedNoSumsOverOlder!.SumsUrl == null && !pickedNoSumsOverOlder.CanVerify, "Newer release without SHA256SUMS.txt must remain unverifiable");

            var pickedNoSumsOverOlderAsc = UpdateMath.PickLatest(JsonSerializer.Serialize(new[] { r120, r300NoSums }));
            Check(pickedNoSumsOverOlderAsc != null && pickedNoSumsOverOlderAsc.Version == new Version(3, 0, 0), "Newer release without SHA256SUMS.txt must win regardless of list order");
            Check(pickedNoSumsOverOlderAsc!.SumsUrl == null && !pickedNoSumsOverOlderAsc.CanVerify, "Newer release without SHA256SUMS.txt must remain unverifiable (ascending)");

            // Valid setup URL with a SHA256SUMS.txt URL pointing to another tag or host keeps the release
            // selected, while dropping the foreign SumsUrl so CanVerify == false.
            var r310ForeignTagSums = ReleaseObj("v3.1.0", false, false, "Foreign tag sums",
                (UpdateMath.SetupName, UpdateMath.DownloadPrefix + "v3.1.0/" + UpdateMath.SetupName),
                (UpdateMath.SumsName, UpdateMath.DownloadPrefix + "v3.0.0/" + UpdateMath.SumsName));
            var pickedForeignTagSums = UpdateMath.PickLatest(JsonSerializer.Serialize(new[] { r310ForeignTagSums }));
            Check(pickedForeignTagSums != null && pickedForeignTagSums.Version == new Version(3, 1, 0), "Release with valid setup and foreign-tag sums should still be picked");
            Check(pickedForeignTagSums!.SetupUrl == UpdateMath.DownloadPrefix + "v3.1.0/" + UpdateMath.SetupName, "SetupUrl should be preserved when sums URL is foreign tag");
            Check(pickedForeignTagSums.SumsUrl == null && !pickedForeignTagSums.CanVerify, "Foreign-tag SHA256SUMS.txt URL must be ignored (SumsUrl == null, CanVerify == false)");

            var r311ForeignHostSums = ReleaseObj("v3.1.1", false, false, "Foreign host sums",
                (UpdateMath.SetupName, UpdateMath.DownloadPrefix + "v3.1.1/" + UpdateMath.SetupName),
                (UpdateMath.SumsName, "https://evil.example.com/v3.1.1/" + UpdateMath.SumsName));
            var pickedForeignHostSums = UpdateMath.PickLatest(JsonSerializer.Serialize(new[] { r311ForeignHostSums }));
            Check(pickedForeignHostSums != null && pickedForeignHostSums.Version == new Version(3, 1, 1), "Release with valid setup and foreign-host sums should still be picked");
            Check(pickedForeignHostSums!.SetupUrl == UpdateMath.DownloadPrefix + "v3.1.1/" + UpdateMath.SetupName, "SetupUrl should be preserved when sums URL is foreign host");
            Check(pickedForeignHostSums.SumsUrl == null && !pickedForeignHostSums.CanVerify, "Foreign-host SHA256SUMS.txt URL must be ignored (SumsUrl == null, CanVerify == false)");

            // Tag is valid, but asset name and URL filename differ (e.g. SHA256SUMS.txt pointing to /RoundtableSetup.exe).
            var r320MismatchedAssetName = ReleaseObj("v3.2.0", false, false, "Mismatched asset filename",
                (UpdateMath.SetupName, UpdateMath.DownloadPrefix + "v3.2.0/" + UpdateMath.SetupName),
                (UpdateMath.SumsName, UpdateMath.DownloadPrefix + "v3.2.0/" + UpdateMath.SetupName));
            var pickedMismatchedAssetName = UpdateMath.PickLatest(JsonSerializer.Serialize(new[] { r320MismatchedAssetName }));
            Check(pickedMismatchedAssetName != null && pickedMismatchedAssetName.Version == new Version(3, 2, 0), "Release with valid setup and mismatched sums filename should still be picked");
            Check(pickedMismatchedAssetName!.SetupUrl == UpdateMath.DownloadPrefix + "v3.2.0/" + UpdateMath.SetupName, "SetupUrl should be preserved when sums URL filename differs");
            Check(pickedMismatchedAssetName.SumsUrl == null && !pickedMismatchedAssetName.CanVerify, "SHA256SUMS.txt asset with mismatched URL filename must yield SumsUrl == null and CanVerify == false");

            // Prerelease and draft are skipped.
            var rPrerelease = ReleaseObj("v4.0.0", false, true, "Pre",
                (UpdateMath.SetupName, UpdateMath.DownloadPrefix + "v4.0.0/" + UpdateMath.SetupName),
                (UpdateMath.SumsName, UpdateMath.DownloadPrefix + "v4.0.0/" + UpdateMath.SumsName));
            var rDraft = ReleaseObj("v5.0.0", true, false, "Draft",
                (UpdateMath.SetupName, UpdateMath.DownloadPrefix + "v5.0.0/" + UpdateMath.SetupName),
                (UpdateMath.SumsName, UpdateMath.DownloadPrefix + "v5.0.0/" + UpdateMath.SumsName));
            var pickedNonPreDraft = UpdateMath.PickLatest(JsonSerializer.Serialize(new[] { rDraft, rPrerelease, r120 }));
            Check(pickedNonPreDraft != null && pickedNonPreDraft.Version == new Version(1, 2, 0), "Draft and prerelease must be skipped");

            // Bad tag is skipped.
            var rBadTag = ReleaseObj("v6.0.0-rc1", false, false, "Bad tag",
                (UpdateMath.SetupName, UpdateMath.DownloadPrefix + "v6.0.0-rc1/" + UpdateMath.SetupName),
                (UpdateMath.SumsName, UpdateMath.DownloadPrefix + "v6.0.0-rc1/" + UpdateMath.SumsName));
            Check(UpdateMath.PickLatest(JsonSerializer.Serialize(new[] { rBadTag })) == null, "Bad tag release must be skipped");

            // URL from another repo or host or wrong tag path is rejected.
            var rOtherRepo = ReleaseObj("v7.0.0", false, false, "Other repo",
                (UpdateMath.SetupName, "https://github.com/other/repo/releases/download/v7.0.0/" + UpdateMath.SetupName),
                (UpdateMath.SumsName, UpdateMath.DownloadPrefix + "v7.0.0/" + UpdateMath.SumsName));
            var rOtherHost = ReleaseObj("v7.0.1", false, false, "Other host",
                (UpdateMath.SetupName, "https://evil.example.com/v7.0.1/" + UpdateMath.SetupName),
                (UpdateMath.SumsName, UpdateMath.DownloadPrefix + "v7.0.1/" + UpdateMath.SumsName));
            var rWrongTagUrl = ReleaseObj("v7.0.2", false, false, "Wrong tag url",
                (UpdateMath.SetupName, UpdateMath.DownloadPrefix + "v7.0.0/" + UpdateMath.SetupName),
                (UpdateMath.SumsName, UpdateMath.DownloadPrefix + "v7.0.2/" + UpdateMath.SumsName));
            Check(UpdateMath.PickLatest(JsonSerializer.Serialize(new[] { rOtherRepo, rOtherHost, rWrongTagUrl })) == null, "Untrusted or mismatched asset URLs must be rejected");

            // Null body gives empty Notes.
            var rNullBody = ReleaseObj("v1.0.0", false, false, null,
                (UpdateMath.SetupName, UpdateMath.DownloadPrefix + "v1.0.0/" + UpdateMath.SetupName),
                (UpdateMath.SumsName, UpdateMath.DownloadPrefix + "v1.0.0/" + UpdateMath.SumsName));
            var pickedNullBody = UpdateMath.PickLatest(JsonSerializer.Serialize(new[] { rNullBody }));
            Check(pickedNullBody != null && pickedNullBody.Notes == "", "Null body should become empty string Notes");

            // Invalid JSON and empty array return null without throwing.
            Check(UpdateMath.PickLatest("[]") == null, "Empty JSON array should return null");
            Check(UpdateMath.PickLatest("{}") == null, "Non-array JSON should return null");
            Check(UpdateMath.PickLatest("") == null, "Empty string should return null");
            Check(UpdateMath.PickLatest("{not valid json") == null, "Invalid JSON should return null");
        }

        private static object ReleaseObj(string tag, bool draft, bool prerelease, string? body, params (string Name, string Url)[] assets)
        {
            var assetList = new List<object>(assets.Length);
            foreach (var asset in assets)
            {
                assetList.Add(new { name = asset.Name, browser_download_url = asset.Url });
            }
            return new
            {
                tag_name = tag,
                draft = draft,
                prerelease = prerelease,
                body = body,
                assets = assetList
            };
        }
    }
}
