[Setup]
AppId={{8E75B3C2-11DB-4AB1-9D06-1BFCC9D1E407}
AppName=Thong Khong Toolbox
AppVersion={#ToolboxVersion}
AppPublisher=Thong Khong Toolbox
AppPublisherURL=https://github.com/thongteevee/thong-khong-toolbox
AppSupportURL=https://github.com/thongteevee/thong-khong-toolbox/issues
AppUpdatesURL=https://github.com/thongteevee/thong-khong-toolbox/releases/latest
DefaultDirName={localappdata}\Programs\Thong Khong Toolbox
DefaultGroupName=Thong Khong Toolbox
DisableProgramGroupPage=yes
DisableWelcomePage=no
PrivilegesRequired=lowest
OutputBaseFilename=ThongKhongToolboxSetup
WizardStyle=modern
; Miku art from assets\miku\Build-InstallerArt.ps1 (KEI / Crypton Future Media, CC BY-NC 3.0). The credit is on the welcome page.
WizardImageFile=..\assets\miku\installer-art\toolbox-wizard-100.bmp,..\assets\miku\installer-art\toolbox-wizard-125.bmp,..\assets\miku\installer-art\toolbox-wizard-150.bmp,..\assets\miku\installer-art\toolbox-wizard-175.bmp,..\assets\miku\installer-art\toolbox-wizard-200.bmp,..\assets\miku\installer-art\toolbox-wizard-250.bmp
WizardSmallImageFile=..\assets\miku\installer-art\toolbox-wizard-small-100.bmp,..\assets\miku\installer-art\toolbox-wizard-small-125.bmp,..\assets\miku\installer-art\toolbox-wizard-small-150.bmp,..\assets\miku\installer-art\toolbox-wizard-small-175.bmp,..\assets\miku\installer-art\toolbox-wizard-small-200.bmp,..\assets\miku\installer-art\toolbox-wizard-small-250.bmp
WizardImageStretch=no
SetupIconFile=..\assets\toolbox.ico
LicenseFile=UserAgreement.txt
InfoBeforeFile=PrivacyPolicy.txt
UninstallDisplayIcon={app}\ThongKhongToolbox.exe

[Messages]
WelcomeLabel1=Hi! Let's set up Thong Khong Toolbox
WelcomeLabel2=This installs [name/ver] on your computer: Sling shift matching, WinOpt duplicate discovery and AI Roundtable, all in one place.%n%nArt: Hatsune Miku © Crypton Future Media, Inc. 2007, illustration by KEI, CC BY-NC 3.0. Thong Khong Toolbox is not made or endorsed by Crypton Future Media.
FinishedHeadingLabel=All set!
WizardInfoBefore=Privacy Policy
InfoBeforeLabel=Review how Toolbox handles your data before installing.
InfoBeforeClickLabel=Click Next to continue.

[Tasks]
Name: "desktopicon"; Description: "Create a desktop shortcut"; Flags: unchecked

[Files]
Source: "{#ToolboxExe}"; DestDir: "{app}"; Flags: ignoreversion
Source: "UserAgreement.txt"; DestDir: "{app}"; Flags: ignoreversion
Source: "PrivacyPolicy.txt"; DestDir: "{app}"; Flags: ignoreversion
#ifdef RoundtableSetup
Source: "{#RoundtableSetup}"; DestDir: "{tmp}"; Flags: deleteafterinstall
#endif

[Icons]
Name: "{group}\Thong Khong Toolbox"; Filename: "{app}\ThongKhongToolbox.exe"; WorkingDir: "{app}"
Name: "{userdesktop}\Thong Khong Toolbox"; Filename: "{app}\ThongKhongToolbox.exe"; WorkingDir: "{app}"; Tasks: desktopicon

[Run]
#ifdef RoundtableSetup
; Installing the Toolbox installs Roundtable too, with its own installer (its own Start menu entry and uninstaller).
Filename: "{tmp}\RoundtableSetup.exe"; Parameters: "/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /SP-"; StatusMsg: "Installing Roundtable..."; Flags: waituntilterminated
#endif
Filename: "{app}\ThongKhongToolbox.exe"; Description: "Launch Thong Khong Toolbox"; Flags: postinstall nowait skipifsilent unchecked

[Code]
// Miku theme colors (Inno uses $BBGGRR): soft pink pages, teal headings, mint header strip.
procedure InitializeWizard();
begin
  WizardForm.WelcomePage.Color := $F9F4FF;
  WizardForm.FinishedPage.Color := $F9F4FF;
  WizardForm.WelcomeLabel1.Font.Color := $837F00;
  WizardForm.WelcomeLabel2.Font.Color := $433E21;
  WizardForm.FinishedHeadingLabel.Font.Color := $837F00;
  WizardForm.FinishedLabel.Font.Color := $433E21;
  WizardForm.MainPanel.Color := $EEF2D8;
  WizardForm.PageNameLabel.Font.Color := $837F00;
  WizardForm.PageDescriptionLabel.Font.Color := $433E21;
end;

function InitializeSetup(): Boolean;
var
  FrameworkRelease: Cardinal;
begin
  Result := RegQueryDWordValue(HKLM32, 'SOFTWARE\Microsoft\NET Framework Setup\NDP\v4\Full',
    'Release', FrameworkRelease) and (FrameworkRelease >= 528040);
  if not Result then
    MsgBox('Thong Khong Toolbox requires .NET Framework 4.8 or later. Install it from Microsoft and run Setup again.', mbError, MB_OK);
end;
