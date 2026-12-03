# Plan: AI Roundtable launcher

- **Why a launcher, not an embedded browser**: Toolbox builds with the .NET Framework 4 `csc` compiler and no NuGet. Embedding WebView2 would add three Microsoft DLLs to the build and installer. Launching Roundtable as its own Edge app window keeps Toolbox dependency-free and matches the launcher/game model the user asked for.
- **Why bundle as a resource**: Toolbox already ships Playwright as an embedded zip. Reusing that pattern means one EXE carries everything, the updater keeps working unchanged, and the installer needs no new files.
- **Files**: `src/Features/Roundtable/RoundtableLauncher.cs` (no WPF, testable), `src/Features/Roundtable/Views/RoundtableView.cs` (UI built in code with theme resource references), small edits in `Toolbox.xaml`, `ToolboxWindow.cs`, `ToolboxWindow.Navigation.cs`.
