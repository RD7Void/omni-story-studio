; Inno Setup Script — Omni Story Studio
; Créditos: RD7 Void | Licença: MIT

#define MyAppName "Omni Story Studio"
#define MyAppVersion "1.1.0"
#define MyAppPublisher "RD7 Void"
#define MyAppURL "https://github.com/RD7Void/omni-story-studio"
#define MyAppExeName "omni-story-studio.exe"

[Setup]
AppId={{8D6E4E1B-3B89-4F91-A7C2-7F3E21B0D9A1}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppPublisher={#MyAppPublisher}
AppPublisherURL={#MyAppURL}
AppSupportURL={#MyAppURL}
AppUpdatesURL={#MyAppURL}
DefaultDirName={localappdata}\Programs\OmniStoryStudio
DefaultGroupName={#MyAppName}
LicenseFile=..\LICENSE
OutputDir=..\dist-installer
OutputBaseFilename=OmniStoryStudio-Setup-{#MyAppVersion}
SetupIconFile=..\assets\omni-icon.ico
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
PrivilegesRequired=lowest

[Languages]
Name: "brazilianportuguese"; MessagesFile: "compiler:Languages\BrazilianPortuguese.isl"

[Tasks]
Name: "desktopicon"; Description: "Criar atalho na Área de Trabalho"; GroupDescription: "Atalhos adicionais:"

[Files]
Source: "..\omni-story-studio.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\LICENSE"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\README.md"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\examples\*"; DestDir: "{app}\examples"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "..\flow-bridge\*"; DestDir: "{app}\flow-bridge"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "C:\Users\Admin\AppData\Local\Nexory Cloud\binaries\ffmpeg.exe"; DestDir: "{app}\binaries"; Flags: ignoreversion
Source: "C:\Users\Admin\AppData\Local\Nexory Cloud\binaries\ffprobe.exe"; DestDir: "{app}\binaries"; Flags: ignoreversion

[Icons]
Name: "{group}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"
Name: "{group}\Desinstalar {#MyAppName}"; Filename: "{uninstallexe}"
Name: "{autodesktop}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; Tasks: desktopicon

[Run]
Filename: "{app}\{#MyAppExeName}"; Description: "Abrir {#MyAppName} agora"; Flags: nowait postinstall skipifsilent
