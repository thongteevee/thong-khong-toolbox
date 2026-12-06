; Roundtable's own installer. Installs the app files and Roundtable.exe into the same versioned folder the Toolbox
; uses (%LOCALAPPDATA%\ThongKhongToolbox\Roundtable\app-<bundle hash>), so the Toolbox and Roundtable share one copy
; and the same chats. Chats, uploads and memory live in ...\Roundtable\data: never installed over or uninstalled.
; Built by Build-Release.ps1 with /DRoundtableVersion, /DRoundtableFolder (app-<hash>) and /DRoundtableStage.
[Setup]
AppId={{5B0C6E1F-3C2A-4F7B-9B8E-0D7A4E2C9F61}
AppName=Roundtable
AppVersion={#RoundtableVersion}
AppPublisher=Thong Khong Toolbox
AppPublisherURL=https://github.com/thongteevee/thong-khong-toolbox
AppSupportURL=https://github.com/thongteevee/thong-khong-toolbox/issues
AppUpdatesURL=https://github.com/thongteevee/thong-khong-toolbox/releases/latest
DefaultDirName={localappdata}\ThongKhongToolbox\Roundtable\{#RoundtableFolder}
UsePreviousAppDir=no
DisableDirPage=yes
DefaultGroupName=Roundtable
DisableProgramGroupPage=yes
DisableReadyPage=yes
DisableWelcomePage=no
PrivilegesRequired=lowest
OutputBaseFilename=RoundtableSetup
#if Ver >= 0x06060000
WizardStyle=modern dark
#else
WizardStyle=modern
#endif
WizardSizePercent=110
WizardImageStretch=yes
SetupIconFile=..\apps\Roundtable.Desktop\Assets\Roundtable.ico
WizardImageFile=..\apps\Roundtable.Desktop\Assets\wizard-100.bmp,..\apps\Roundtable.Desktop\Assets\wizard-125.bmp,..\apps\Roundtable.Desktop\Assets\wizard-150.bmp,..\apps\Roundtable.Desktop\Assets\wizard-175.bmp,..\apps\Roundtable.Desktop\Assets\wizard-200.bmp,..\apps\Roundtable.Desktop\Assets\wizard-250.bmp
WizardSmallImageFile=..\apps\Roundtable.Desktop\Assets\wizard-small-100.bmp,..\apps\Roundtable.Desktop\Assets\wizard-small-125.bmp,..\apps\Roundtable.Desktop\Assets\wizard-small-150.bmp,..\apps\Roundtable.Desktop\Assets\wizard-small-175.bmp,..\apps\Roundtable.Desktop\Assets\wizard-small-200.bmp,..\apps\Roundtable.Desktop\Assets\wizard-small-250.bmp
LicenseFile=UserAgreement.txt
InfoBeforeFile=PrivacyPolicy.txt
UninstallDisplayIcon={app}\desktop\Roundtable.exe
UninstallDisplayName=Roundtable
CloseApplications=yes

[Messages]
WelcomeLabel1=Roundtable
WelcomeLabel2=Your AI team, on your PC.
WizardInfoBefore=Privacy
InfoBeforeLabel=How Roundtable handles your data.
InfoBeforeClickLabel=Click Next to continue.
FinishedHeadingLabel=Roundtable is ready
FinishedLabel=Roundtable is installed on your PC.
ButtonNext=&Next
ButtonInstall=&Install
ButtonFinish=&Done

[Tasks]
Name: "desktopicon"; Description: "Desktop shortcut"; Flags: unchecked

[Dirs]
; The chats folder outlives every install and uninstall.
Name: "{localappdata}\ThongKhongToolbox\Roundtable\data"; Flags: uninsneveruninstall

[Files]
Source: "{#RoundtableStage}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\Roundtable"; Filename: "{app}\desktop\Roundtable.exe"; WorkingDir: "{app}\desktop"
Name: "{userdesktop}\Roundtable"; Filename: "{app}\desktop\Roundtable.exe"; WorkingDir: "{app}\desktop"; Tasks: desktopicon

[Run]
Filename: "{app}\desktop\Roundtable.exe"; Description: "Open Roundtable"; Flags: postinstall nowait skipifsilent; Check: not ShouldRelaunch
Filename: "{app}\desktop\Roundtable.exe"; Parameters: "--after-update"; WorkingDir: "{app}\desktop"; Flags: nowait; Check: ShouldRelaunch

[Code]
function DesktopRuntimeInstalled(): Boolean;
var
  Shared: String;
  Found: TFindRec;
  Major: Integer;
begin
  Result := False;
  Shared := ExpandConstant('{commonpf64}\dotnet\shared\Microsoft.WindowsDesktop.App\');
  if FindFirst(Shared + '*', Found) then
  try
    repeat
      Major := StrToIntDef(Copy(Found.Name, 1, Pos('.', Found.Name) - 1), 0);
      if Major >= 8 then Result := True;
    until Result or not FindNext(Found);
  finally
    FindClose(Found);
  end;
end;

function ShouldRelaunch(): Boolean;
var
  I: Integer;
  Arg: String;
begin
  Result := False;
  for I := 1 to ParamCount do
  begin
    Arg := ParamStr(I);
    if (CompareText(Arg, '/RELAUNCH') = 0) or (CompareText(Arg, '/RELAUNCH=1') = 0) then
    begin
      Result := True;
      Exit;
    end;
  end;
end;

#if Ver < 0x06060000
procedure InitializeWizard();
begin
  WizardForm.Color := $17110D;
  WizardForm.Font.Color := $F3EDE6;

  WizardForm.MainPanel.Color := $17110D;
  WizardForm.PageNameLabel.Font.Color := $FFA658;
  WizardForm.PageDescriptionLabel.Font.Color := $F3EDE6;

  WizardForm.WelcomePage.Color := $17110D;
  WizardForm.WelcomeLabel1.Font.Color := $FFA658;
  WizardForm.WelcomeLabel2.Font.Color := $F3EDE6;

  WizardForm.InnerPage.Color := $17110D;
  WizardForm.LicensePage.Color := $17110D;
  WizardForm.LicenseLabel1.Font.Color := $F3EDE6;
  WizardForm.LicenseMemo.Color := $221B16;
  WizardForm.LicenseMemo.Font.Color := $F3EDE6;
  WizardForm.LicenseAcceptedRadio.Color := $17110D;
  WizardForm.LicenseAcceptedRadio.Font.Color := $F3EDE6;
  WizardForm.LicenseNotAcceptedRadio.Color := $17110D;
  WizardForm.LicenseNotAcceptedRadio.Font.Color := $F3EDE6;

  WizardForm.InfoBeforePage.Color := $17110D;
  WizardForm.InfoBeforeClickLabel.Font.Color := $F3EDE6;
  WizardForm.InfoBeforeMemo.Color := $221B16;
  WizardForm.InfoBeforeMemo.Font.Color := $F3EDE6;

  WizardForm.SelectTasksPage.Color := $17110D;
  WizardForm.SelectTasksLabel.Font.Color := $F3EDE6;
  WizardForm.TasksList.Color := $221B16;
  WizardForm.TasksList.Font.Color := $F3EDE6;

  WizardForm.PreparingPage.Color := $17110D;
  WizardForm.PreparingLabel.Font.Color := $F3EDE6;

  WizardForm.InstallingPage.Color := $17110D;
  WizardForm.StatusLabel.Font.Color := $F3EDE6;
  WizardForm.FilenameLabel.Font.Color := $F3EDE6;

  WizardForm.FinishedPage.Color := $17110D;
  WizardForm.FinishedHeadingLabel.Font.Color := $FFA658;
  WizardForm.FinishedLabel.Font.Color := $F3EDE6;
end;
#endif

function InitializeSetup(): Boolean;
begin
  Result := DesktopRuntimeInstalled();
  if not Result then
    SuppressibleMsgBox('Roundtable needs .NET 8 Desktop Runtime (or newer): https://dotnet.microsoft.com/download/dotnet/8.0', mbError, MB_OK, IDOK);
end;

// Mark this version as the current one (the Toolbox reads the same file), and say if Node.js is missing.
procedure CurStepChanged(CurStep: TSetupStep);
var
  Ignored: Integer;
begin
  if CurStep = ssPostInstall then
  begin
    SaveStringToFile(ExpandConstant('{localappdata}\ThongKhongToolbox\Roundtable\current.txt'), '{#RoundtableFolder}', False);
    if not Exec(ExpandConstant('{cmd}'), '/C where node', '', SW_HIDE, ewWaitUntilTerminated, Ignored) or (Ignored <> 0) then
      if not FileExists(ExpandConstant('{commonpf64}\nodejs\node.exe')) then
        SuppressibleMsgBox('Node.js not found. Install Node.js LTS before opening Roundtable: https://nodejs.org/', mbInformation, MB_OK, IDOK);
  end;
end;
