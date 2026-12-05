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
DisableDirPage=yes
DefaultGroupName=Roundtable
DisableProgramGroupPage=yes
DisableWelcomePage=no
PrivilegesRequired=lowest
OutputBaseFilename=RoundtableSetup
WizardStyle=modern
SetupIconFile=..\assets\toolbox.ico
LicenseFile=UserAgreement.txt
InfoBeforeFile=PrivacyPolicy.txt
UninstallDisplayIcon={app}\desktop\Roundtable.exe
UninstallDisplayName=Roundtable
CloseApplications=yes

[Messages]
WizardInfoBefore=Privacy Policy
InfoBeforeLabel=Review how Roundtable handles your data before installing.
InfoBeforeClickLabel=Click Next to continue.

[Tasks]
Name: "desktopicon"; Description: "Create a desktop shortcut"; Flags: unchecked

[Dirs]
; The chats folder outlives every install and uninstall.
Name: "{localappdata}\ThongKhongToolbox\Roundtable\data"; Flags: uninsneveruninstall

[Files]
Source: "{#RoundtableStage}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\Roundtable"; Filename: "{app}\desktop\Roundtable.exe"; WorkingDir: "{app}\desktop"
Name: "{userdesktop}\Roundtable"; Filename: "{app}\desktop\Roundtable.exe"; WorkingDir: "{app}\desktop"; Tasks: desktopicon

[Run]
Filename: "{app}\desktop\Roundtable.exe"; Description: "Open Roundtable"; Flags: postinstall nowait skipifsilent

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

function InitializeSetup(): Boolean;
begin
  Result := DesktopRuntimeInstalled();
  if not Result then
    MsgBox('Roundtable needs the .NET 8 Desktop Runtime (or newer). Install it from https://dotnet.microsoft.com/download/dotnet/8.0 and run Setup again.', mbError, MB_OK);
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
        SuppressibleMsgBox('Roundtable runs its chats through Node.js, which was not found. Install the Node.js LTS from https://nodejs.org/ before opening Roundtable.', mbInformation, MB_OK, IDOK);
  end;
end;
