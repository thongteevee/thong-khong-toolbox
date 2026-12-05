# Releasing the Toolbox (for any AI or person)

A release is only done once it is on GitHub with all four files. Users get it through **Update now** in the app, and the website links to GitHub's latest release.

## Rules

- Release only when the user asks. Follow `AGENTS.md`: never delete old files, never touch real user data.
- Never read, embed or commit `client_secret_*.json`. Clear `TOOLBOX_GOOGLE_CLIENT_ID` and `TOOLBOX_GOOGLE_CLIENT_SECRET` before building; `Build-Release.ps1` refuses to run if either is set.
- Don't delete or overwrite anything in `dist\`. If `dist\v<version>` already exists, build into a new folder with `-OutputDirectory`.

## Steps

1. **Code is committed and pushed.** `git status` is clean (apart from `COORDINATION.md` and test-output folders), and `main` matches `origin/main`.
2. **Pick the next version.** Run `gh release list -L 1` and add 1 to the last number, for example `v0.1.39` → `0.1.40`. No file needs a version bump; the build stamps it in.
3. **Run the tests that cover the change**, plus `Test-Updates.ps1`:
   ```powershell
   .\Test-Updates.ps1
   ```
   ```powershell
   .\Test-Roundtable.ps1 -PlaywrightModule "C:\Users\thong\hms-website-automation\node_modules\playwright"
   ```
   Also run `Test-Sling.ps1` and `Test-WinOpt.ps1` if those areas changed.
4. **Build the release.** Inno Setup lives in the repo's `dist` folder. Use Playwright core **1.65.2** for the Workday helper (the copy below), not the 1.61 one in `hms-website-automation`:
   ```powershell
   .\Build-Release.ps1 -Version 0.1.40 -InnoCompiler "$PWD\dist\installer-tools\Inno\ISCC.exe" -PlaywrightCoreDirectory "$PWD\dist\release-0.1.24-0ccb5ddbe0e64b1f8b6d9c554f537ed8\dependencies\playwright-core"
   ```
   The output is `dist\v0.1.40\ThongKhongToolbox.exe`, `ThongKhongToolboxSetup.exe`, `RoundtableSetup.exe` and `SHA256SUMS.txt`. Roundtable is bundled from `src\Features\Roundtable\App` automatically. `RoundtableSetup.exe` is Roundtable's own installer (building it needs the .NET 8 SDK). The Toolbox installer carries it and runs it silently, so installing the Toolbox installs Roundtable too.
5. **Check the build.** The EXE's product version matches, and the hashes match `SHA256SUMS.txt`:
   ```powershell
   (Get-Item dist\v0.1.40\ThongKhongToolbox.exe).VersionInfo.ProductVersion
   ```
6. **Publish on GitHub** with the matching tag, on `main`, with the four files and short release notes:
   ```powershell
   gh release create v0.1.40 --target main --title "v0.1.40 — short summary" --notes-file notes.md dist\v0.1.40\ThongKhongToolbox.exe dist\v0.1.40\ThongKhongToolboxSetup.exe dist\v0.1.40\RoundtableSetup.exe dist\v0.1.40\SHA256SUMS.txt
   ```
   Notes style: a few short **bold-titled** paragraphs in plain words. If Roundtable changed, end with "After updating, stop and restart Roundtable to load the new version." Always end with "The portable EXE, the Toolbox and Roundtable installers and SHA-256 checksums are included."
7. **Verify it's live.** `gh release view --json tagName,isLatest,assets` shows the new tag as latest with all four files. Download the files back into a new empty folder (`gh release download v0.1.40`) and confirm their hashes match `SHA256SUMS.txt`. The file has Windows line endings, so in Git Bash use `tr -d '\r' < SHA256SUMS.txt | sha256sum -c -`.
8. **Tell the user** the version and link. The installed app updates through **Update now** in the app.
