# -*- coding: utf-8 -*-
Target amd64-unicode
Unicode true
ManifestDPIAware true
RequestExecutionLevel user
SetCompressor /SOLID lzma
SetCompressorDictSize 32
SetOverwrite on
ShowInstDetails show
ShowUninstDetails hide
ReserveFile "${DATA_TOOL}"

!include "MUI2.nsh"
!include "FileFunc.nsh"
!include "LogicLib.nsh"
!include "WordFunc.nsh"
!include "StrFunc.nsh"
!include "nsDialogs.nsh"
!include "x64.nsh"
!include "shortcuts.nsh"
${StrStr}

!define PRODUCT "Narrow Signal"
!define SHORTCUT "Narrow Signal Code"
!define APP_EXE "Nuvora Code.exe"
!define LEGACY_ICON "resources\narrow-signal.ico"
!define UNINSTALL_EXE "Uninstall Narrow Signal.exe"
!define GUID "c6ae03d5-1508-5046-bd1e-d105074e41b3"
!define INSTALL_KEY "Software\${GUID}"
!define UNINSTALL_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\${GUID}"

Name "${PRODUCT} ${APP_VERSION}"
OutFile "${OUT_EXE}"
InstallDir "$LOCALAPPDATA\Programs\${SHORTCUT}"
VIProductVersion "${WIN_VERSION}"
VIAddVersionKey /LANG=1033 "ProductName" "${PRODUCT}"
VIAddVersionKey /LANG=1033 "ProductVersion" "${APP_VERSION}"
VIAddVersionKey /LANG=1033 "FileDescription" "Narrow Signal Setup"
VIAddVersionKey /LANG=1033 "FileVersion" "${APP_VERSION}"
VIAddVersionKey /LANG=1033 "LegalCopyright" "Copyright Nuvora Code contributors"

!ifdef SIGN_DRIVER
  !uninstfinalize '"${SIGN_NODE}" "${SIGN_DRIVER}" --sign-file "%1"' = 0
  !finalize '"${SIGN_NODE}" "${SIGN_DRIVER}" --sign-file "%1"' = 0
!endif

!define MUI_ICON "${APP_ICON}"
!define MUI_UNICON "${APP_ICON}"
!define MUI_HEADERIMAGE
!define MUI_HEADERIMAGE_RIGHT
!define MUI_HEADERIMAGE_BITMAP "${BRAND_HEADER}"
!define MUI_BGCOLOR FFFFFF
!define MUI_TEXTCOLOR 191919
!define MUI_CUSTOMFUNCTION_GUIINIT NuvoraWizardInit
!define MUI_CUSTOMFUNCTION_UNGUIINIT un.NuvoraWizardInit
!define MUI_ABORTWARNING
Page custom NuvoraWelcomePage
Page custom NuvoraModePage NuvoraModeLeave
Page custom NuvoraDirectoryPage NuvoraDirectoryLeave
Page custom NuvoraShortcutPage NuvoraShortcutLeave
!insertmacro MUI_PAGE_INSTFILES
Page custom NuvoraFinishPage NuvoraFinishLeave
UninstPage custom un.NuvoraWelcomePage
UninstPage custom un.NuvoraDataPage un.NuvoraDataLeave
!insertmacro MUI_UNPAGE_INSTFILES
UninstPage custom un.NuvoraFinishPage
!insertmacro MUI_LANGUAGE "English"
!insertmacro MUI_LANGUAGE "SimpChinese"

LangString Need64 ${LANG_ENGLISH} "This installer requires 64-bit Windows."
LangString Need64 ${LANG_SIMPCHINESE} "请在 64 位 Windows 上运行此安装包。"
LangString SetupBusy ${LANG_ENGLISH} "Another Narrow Signal installer is running."
LangString SetupBusy ${LANG_SIMPCHINESE} "另一个 Narrow Signal 安装程序正在运行。"
LangString MachineInstall ${LANG_ENGLISH} "Narrow Signal is installed for all users. Uninstall that copy first to switch to a current-user installation. The existing uninstaller can retain your data."
LangString MachineInstall ${LANG_SIMPCHINESE} "检测到为所有用户安装的 Narrow Signal。请先通过原卸载程序保留数据并卸载，再安装当前用户版本。"
LangString LegacyInstall ${LANG_ENGLISH} "The existing installation record or location is unsupported. Use its uninstaller to keep your data before running this setup."
LangString LegacyInstall ${LANG_SIMPCHINESE} "现有安装记录或路径无法识别。请先通过原卸载程序保留数据并卸载，再运行此安装包。"
LangString UnregisteredFolder ${LANG_ENGLISH} "The selected folder $INSTDIR is not empty. Choose a separate, empty application folder."
LangString UnregisteredFolder ${LANG_SIMPCHINESE} "文件夹 $INSTDIR 中已有文件。请选择另一个空文件夹。"
LangString Downgrade ${LANG_ENGLISH} "Version $InstalledVersion is newer than this package. Use Setup for that version or a later version."
LangString Downgrade ${LANG_SIMPCHINESE} "已安装的 $InstalledVersion 比此安装包更新。请使用同版或更新的安装包。"
LangString SilentSame ${LANG_ENGLISH} "This version is installed. Double-click Setup and choose the option to keep your data and repair the application."
LangString SilentSame ${LANG_SIMPCHINESE} "已安装此版本。请双击安装包，再选择「保留数据并修复程序」。"
LangString VersionChanges ${LANG_ENGLISH} "Installed $InstalledVersion    Setup ${APP_VERSION}"
LangString VersionChanges ${LANG_SIMPCHINESE} "已安装 $InstalledVersion    安装包 ${APP_VERSION}"
LangString ModeHeader ${LANG_ENGLISH} "Installation options"
LangString ModeHeader ${LANG_SIMPCHINESE} "选择安装方式"
LangString ModeSubheader ${LANG_ENGLISH} "Choose how Setup handles local Narrow Signal data."
LangString ModeSubheader ${LANG_SIMPCHINESE} "选择如何处理 Narrow Signal 的本机数据。"
LangString KeepData ${LANG_ENGLISH} "Keep local data and update"
LangString KeepData ${LANG_SIMPCHINESE} "保留数据并更新"
LangString RepairInstall ${LANG_ENGLISH} "Keep local data and repair the application"
LangString RepairInstall ${LANG_SIMPCHINESE} "保留数据并修复程序"
LangString EraseInstall ${LANG_ENGLISH} "Delete local data and install"
LangString EraseInstall ${LANG_SIMPCHINESE} "删除数据并安装"
LangString EraseReinstall ${LANG_ENGLISH} "Delete local data and reinstall"
LangString EraseReinstall ${LANG_SIMPCHINESE} "删除数据并重新安装"
LangString EraseDescription ${LANG_ENGLISH} "Deleting local data resets sessions, settings, saved model keys and the default workspace."
LangString EraseDescription ${LANG_SIMPCHINESE} "删除本机数据会清空会话、设置、已保存的模型密钥和默认工作区。"
LangString EraseConfirm ${LANG_ENGLISH} "Delete the local data in these folders?$\r$\n$\r$\n$PROFILE\.nuvora-code$\r$\n$APPDATA\Nuvora Code$\r$\n$APPDATA\nuvora-code"
LangString EraseConfirm ${LANG_SIMPCHINESE} "确认删除下列目录中的本机数据？$\r$\n$\r$\n$PROFILE\.nuvora-code$\r$\n$APPDATA\Nuvora Code$\r$\n$APPDATA\nuvora-code"
LangString CustomHome ${LANG_ENGLISH} "Your data is in a custom workspace. Setup can only clear the default workspace. Choose the option to keep local data to continue."
LangString CustomHome ${LANG_SIMPCHINESE} "你使用了自定义工作区，安装程序只能清理默认工作区。请选择保留数据的选项继续。"
LangString ChangedInstall ${LANG_ENGLISH} "The existing installation changed. Close this setup and run it again."
LangString ChangedInstall ${LANG_SIMPCHINESE} "检测到现有安装已发生变化。请关闭并重新打开安装程序。"
LangString CloseApplication ${LANG_ENGLISH} "Close all Narrow Signal windows before continuing."
LangString CloseApplication ${LANG_SIMPCHINESE} "请先退出 Narrow Signal，再继续安装。"
LangString ProcessUnknown ${LANG_ENGLISH} "Setup could not read the Windows process list. Close Narrow Signal and try again."
LangString ProcessUnknown ${LANG_SIMPCHINESE} "安装程序无法检查 Narrow Signal 的运行状态。请关闭应用后重试。"
LangString CannotStage ${LANG_ENGLISH} "Setup could not prepare the program files. Check free space and access to the install folder."
LangString CannotStage ${LANG_SIMPCHINESE} "安装程序未能准备程序文件，请检查磁盘空间和安装目录权限。"
LangString CannotSwap ${LANG_ENGLISH} "Setup could not replace the program files. Close the application and try again."
LangString CannotSwap ${LANG_SIMPCHINESE} "无法替换程序文件。请退出 Narrow Signal 后重试。"
LangString CannotRecover ${LANG_ENGLISH} "Setup could not restore the previous program folder. Its files are still in $BackupDir."
LangString CannotRecover ${LANG_SIMPCHINESE} "安装程序未能恢复原程序目录，原有程序文件仍位于 $BackupDir。"
LangString CannotCheckData ${LANG_ENGLISH} "Setup could not access your data. Close Narrow Signal, including any copies running in a terminal, and check that you can open the data folders."
LangString CannotCheckData ${LANG_SIMPCHINESE} "无法处理本机数据。请关闭所有正在运行的 Narrow Signal，包括从终端启动的程序，再检查能否打开数据文件夹。"
LangString CannotReset ${LANG_ENGLISH} "Setup could not finish the reset. Any recoverable data moves were rolled back."
LangString CannotReset ${LANG_SIMPCHINESE} "未能清空本机数据。安装程序已尝试把文件放回原处，请检查数据文件夹。"
LangString Leftovers ${LANG_ENGLISH} "Setup finished. Some files still need to be cleaned up.$\r$\n$ToolOutput"
LangString Leftovers ${LANG_SIMPCHINESE} "操作已完成。以下内容仍需清理。$\r$\n$ToolOutput"
LangString UninstallData ${LANG_ENGLISH} "Local data"
LangString UninstallData ${LANG_SIMPCHINESE} "本机数据"
LangString UninstallDataDetail ${LANG_ENGLISH} "Choose whether to keep your conversations and settings."
LangString UninstallDataDetail ${LANG_SIMPCHINESE} "选择是否保留对话和设置。"
LangString UninstallPurge ${LANG_ENGLISH} "Clear local conversations, settings and saved model keys"
LangString UninstallPurge ${LANG_SIMPCHINESE} "清除本机对话、设置和已保存的模型密钥"
LangString UninstallKeep ${LANG_ENGLISH} "By default, uninstall keeps personal data and removes this installation, its shortcuts, caches and scheduled tasks."
LangString UninstallKeep ${LANG_SIMPCHINESE} "默认保留个人数据，并移除本安装的程序、快捷方式、缓存和后台任务。"
LangString UninstallCustom ${LANG_ENGLISH} "This installation uses a custom workspace. Its data and model keys will be kept."
LangString UninstallCustom ${LANG_SIMPCHINESE} "当前使用自定义工作区，其数据和模型密钥将保留。"
LangString CannotUninstall ${LANG_ENGLISH} "Setup could not remove the installation safely. Close Narrow Signal and verify the program directory."
LangString CannotUninstall ${LANG_SIMPCHINESE} "未能安全卸载。请关闭 Narrow Signal 并检查安装目录。"
LangString ProgramLeftovers ${LANG_ENGLISH} "Old program files are still in $BackupDir."
LangString ProgramLeftovers ${LANG_SIMPCHINESE} "旧程序文件仍位于 $BackupDir。"
LangString InvalidDirectory ${LANG_ENGLISH} "Choose a separate, empty application folder on a local drive. Do not select a drive root or a data folder."
LangString InvalidDirectory ${LANG_SIMPCHINESE} "请选择本地磁盘中独立的空目录，不要选择磁盘根目录或数据目录。"
LangString ShortcutHeader ${LANG_ENGLISH} "Shortcuts"
LangString ShortcutHeader ${LANG_SIMPCHINESE} "创建快捷方式"
LangString ShortcutSubheader ${LANG_ENGLISH} "Choose where to add Narrow Signal shortcuts."
LangString ShortcutSubheader ${LANG_SIMPCHINESE} "选择在哪里添加 Narrow Signal 快捷方式。"
LangString DesktopShortcutLabel ${LANG_ENGLISH} "Create a desktop shortcut"
LangString DesktopShortcutLabel ${LANG_SIMPCHINESE} "创建桌面快捷方式"
LangString StartMenuShortcutLabel ${LANG_ENGLISH} "Create a Start menu shortcut"
LangString StartMenuShortcutLabel ${LANG_SIMPCHINESE} "创建开始菜单快捷方式"
LangString SetupWelcome ${LANG_ENGLISH} "Install Narrow Signal"
LangString SetupWelcome ${LANG_SIMPCHINESE} "安装 Narrow Signal"
LangString SetupWelcomeDetail ${LANG_ENGLISH} "Set up your local AI workspace. You can choose a folder and decide where to create shortcuts."
LangString SetupWelcomeDetail ${LANG_SIMPCHINESE} "接下来可以选择安装位置，以及是否在桌面和开始菜单创建快捷方式。"
LangString ExistingSetupDetail ${LANG_ENGLISH} "Narrow Signal will stay in its current folder. On the next screen, choose whether to keep your conversations and settings."
LangString ExistingSetupDetail ${LANG_SIMPCHINESE} "将使用原来的安装位置。接下来可以选择是否保留会话和设置。"

LangString RemoveWelcome ${LANG_ENGLISH} "Uninstall Narrow Signal"
LangString RemoveWelcome ${LANG_SIMPCHINESE} "卸载 Narrow Signal"
LangString RemoveWelcomeDetail ${LANG_ENGLISH} "Remove this copy of Narrow Signal. Your conversations and settings are kept by default."
LangString RemoveWelcomeDetail ${LANG_SIMPCHINESE} "移除此安装的 Narrow Signal。默认保留你的会话和设置。"
LangString SetupComplete ${LANG_ENGLISH} "Narrow Signal is ready"
LangString SetupComplete ${LANG_SIMPCHINESE} "Narrow Signal 已就绪"
LangString SetupCompleteDetail ${LANG_ENGLISH} "Setup finished. Open Narrow Signal now or start it later from your chosen location."
LangString SetupCompleteDetail ${LANG_SIMPCHINESE} "安装完成。你可以现在打开 Narrow Signal，也可以稍后从安装位置启动。"
LangString RemoveComplete ${LANG_ENGLISH} "Narrow Signal was removed"
LangString RemoveComplete ${LANG_SIMPCHINESE} "Narrow Signal 已卸载"
LangString RemoveCompleteDetail ${LANG_ENGLISH} "Uninstall finished. Any cleanup items that need attention were shown during removal."
LangString RemoveCompleteDetail ${LANG_SIMPCHINESE} "卸载完成。如有需要手动处理的文件，卸载过程中已显示相应提示。"
LangString LaunchApp ${LANG_ENGLISH} "Open Narrow Signal after closing Setup"
LangString LaunchApp ${LANG_SIMPCHINESE} "关闭向导后打开 Narrow Signal"
LangString InstallLocation ${LANG_ENGLISH} "Install location"
LangString InstallLocation ${LANG_SIMPCHINESE} "安装位置"
LangString InstallLocationDetail ${LANG_ENGLISH} "Select an empty folder or browse to a parent folder for Narrow Signal."
LangString InstallLocationDetail ${LANG_SIMPCHINESE} "可直接指定空目录，也可浏览选择磁盘或已有文件的目录，程序将使用独立子目录。"
LangString ChooseFolder ${LANG_ENGLISH} "Browse…"
LangString ChooseFolder ${LANG_SIMPCHINESE} "浏览…"

LangString UseChild ${LANG_ENGLISH} "Use this separate folder to keep existing files untouched?$\r$\n$INSTDIR"
LangString UseChild ${LANG_SIMPCHINESE} "要安装到下面的新文件夹吗？原文件会保留。$\r$\n$INSTDIR"
LangString NoWrite ${LANG_ENGLISH} "Setup cannot write to $InstallParent. Choose a writable location or restore the default."
LangString NoWrite ${LANG_SIMPCHINESE} "无法写入 $InstallParent。请选择有写入权限的目录，或恢复默认位置。"
LangString UseDefault ${LANG_ENGLISH} "Restore default location"
LangString UseDefault ${LANG_SIMPCHINESE} "恢复默认位置"
LangString LongPath ${LANG_ENGLISH} "Choose a shorter folder so all program files fit the Windows installer path limit."
LangString LongPath ${LANG_SIMPCHINESE} "安装路径过长，部分程序文件无法解压。请选择更短的目录。"

Var InstalledVersion
Var InstalledFolder
Var FirstVersion
Var FirstFolder
Var Relation
Var Action
Var ClearHome
Var CustomWorkspace
Var KeepOption
Var CleanOption
Var Stage
Var BackupDir
Var Existed
Var ToolExit
Var ToolOutput
Var SetupMutex
Var InstallParent
Var DesktopShortcut
Var StartMenuShortcut
Var DesktopOption
Var StartMenuOption
Var WizardHeading
Var WizardPath
Var LaunchOption

!macro DefineWizardInit prefix
Function ${prefix}NuvoraWizardInit
  CreateFont $WizardHeading "$(^Font)" 17 600
FunctionEnd
!macroend

!insertmacro DefineWizardInit ""
!insertmacro DefineWizardInit "un."

!macro NuvoraWizardPage title detail
  !insertmacro MUI_HEADER_TEXT "${title}" "${detail}"
  nsDialogs::Create 1018
  Pop $0
  ${If} $0 == error
    Abort
  ${EndIf}
  SetCtlColors $0 191919 FFFFFF
!macroend

!macro NuvoraSummary title detail
  !insertmacro NuvoraWizardPage "Narrow Signal" ""
  ${NSD_CreateLabel} 10u 9u 92% 16u "${PRODUCT}  ${APP_VERSION}"
  Pop $0
  SetCtlColors $0 515151 FFFFFF
  ${NSD_CreateLabel} 10u 32u 92% 29u "${title}"
  Pop $0
  SendMessage $0 ${WM_SETFONT} $WizardHeading 1
  SetCtlColors $0 191919 FFFFFF
  ${NSD_CreateLabel} 10u 68u 90% 39u "${detail}"
  Pop $0
  SetCtlColors $0 555555 FFFFFF
!macroend

Function NuvoraWelcomePage
  ${If} $Relation == "fresh"
    !insertmacro NuvoraSummary "$(SetupWelcome)" "$(SetupWelcomeDetail)"
  ${Else}
    !insertmacro NuvoraSummary "$(SetupWelcome)" "$(ExistingSetupDetail)"
  ${EndIf}
  nsDialogs::Show
FunctionEnd

Function NuvoraFinishPage
  !insertmacro NuvoraSummary "$(SetupComplete)" "$(SetupCompleteDetail)"
  ${NSD_CreateCheckbox} 10u 111u 90% 18u "$(LaunchApp)"
  Pop $LaunchOption
  nsDialogs::Show
FunctionEnd

Function NuvoraFinishLeave
  ${NSD_GetState} $LaunchOption $0
  ${If} $0 == ${BST_CHECKED}
    ExecShell "open" "$INSTDIR\${APP_EXE}"
  ${EndIf}
FunctionEnd

Function un.NuvoraWelcomePage
  !insertmacro NuvoraSummary "$(RemoveWelcome)" "$(RemoveWelcomeDetail)"
  nsDialogs::Show
FunctionEnd

Function un.NuvoraFinishPage
  !insertmacro NuvoraSummary "$(RemoveComplete)" "$(RemoveCompleteDetail)"
  nsDialogs::Show
FunctionEnd

!macro SetupError message code
  MessageBox MB_OK|MB_ICONSTOP "${message}" /SD IDOK
  SetErrorLevel ${code}
  Quit
!macroend

!macro RunData host action arg
  InitPluginsDir
  File /oname=$PLUGINSDIR\nuvora-data-reset.mjs "${DATA_TOOL}"
  System::Call 'kernel32::SetEnvironmentVariableW(w "ELECTRON_RUN_AS_NODE", w "1") i'
  nsExec::ExecToStack /TIMEOUT=60000 '"${host}\${APP_EXE}" --no-warnings "$PLUGINSDIR\nuvora-data-reset.mjs" "${action}" "${arg}"'
  Pop $ToolExit
  Pop $ToolOutput
  System::Call 'kernel32::SetEnvironmentVariableW(w "ELECTRON_RUN_AS_NODE", p 0) i'
!macroend

Function NuvoraCheckVersion
  # Only numeric dotted release versions are compared.
  StrCpy $0 $InstalledVersion
  StrCpy $1 0
  StrCpy $2 0
  ${Do}
    StrCpy $3 $0 1
    ${If} $3 == ""
      ${ExitDo}
    ${EndIf}
    ${If} $3 == "."
      ${If} $1 == 0
        !insertmacro SetupError "$(LegacyInstall)" 1603
      ${EndIf}
      IntOp $2 $2 + 1
      StrCpy $1 0
    ${Else}
      ${StrStr} $4 "0123456789" $3
      ${If} $4 == ""
        !insertmacro SetupError "$(LegacyInstall)" 1603
      ${EndIf}
      IntOp $1 $1 + 1
      ${If} $1 > 4
        !insertmacro SetupError "$(LegacyInstall)" 1603
      ${EndIf}
    ${EndIf}
    StrCpy $0 $0 "" 1
  ${Loop}
  ${If} $2 != 2
  ${OrIf} $1 == 0
    !insertmacro SetupError "$(LegacyInstall)" 1603
  ${EndIf}
FunctionEnd

Function NuvoraProbe
  ReadRegStr $0 HKLM "${INSTALL_KEY}" "InstallLocation"
  ReadRegStr $1 HKLM "${UNINSTALL_KEY}" "DisplayVersion"
  ${If} $0 != ""
  ${OrIf} $1 != ""
    !insertmacro SetupError "$(MachineInstall)" 1603
  ${EndIf}

  ReadRegStr $InstalledFolder HKCU "${INSTALL_KEY}" "InstallLocation"
  ${If} $InstalledFolder == ""
    ReadRegStr $InstalledFolder HKCU "${UNINSTALL_KEY}" "InstallLocation"
  ${EndIf}
  ReadRegStr $InstalledVersion HKCU "${UNINSTALL_KEY}" "DisplayVersion"
  ${If} $InstalledFolder == ""
    StrCpy $Relation "fresh"
    Return
  ${EndIf}
  # An orphaned registration must not require an uninstaller that no longer exists.
  # Keep the saved values for the second probe and overwrite only after a successful install.
  System::Call 'kernel32::GetFileAttributesW(w "$InstalledFolder") i.r0 ?e'
  Pop $1
  ${If} $0 == -1
    ${If} $1 == 2
    ${OrIf} $1 == 3
      StrCpy $Relation "fresh"
      Return
    ${EndIf}
    !insertmacro SetupError "$(LegacyInstall)" 1603
  ${EndIf}
  ${If} $InstalledVersion == ""
    !insertmacro SetupError "$(LegacyInstall)" 1603
  ${EndIf}
  GetFullPathName $InstalledFolder "$InstalledFolder"
  Call NuvoraCheckVersion
  ${VersionCompare} "$InstalledVersion" "${APP_VERSION}" $0
  ${If} $0 == 1
    !insertmacro SetupError "$(Downgrade)" 1638
  ${ElseIf} $0 == 0
    StrCpy $Relation "same"
  ${Else}
    StrCpy $Relation "upgrade"
  ${EndIf}
FunctionEnd

Function .onInit
  ${IfNot} ${RunningX64}
    !insertmacro SetupError "$(Need64)" 1633
  ${EndIf}
  SetRegView 64
  SetShellVarContext current
  System::Call 'kernel32::CreateMutexW(p 0, i 0, w "${GUID}") p.r0 ?e'
  Pop $1
  StrCpy $SetupMutex $0
  ${If} $SetupMutex == 0
  ${OrIf} $1 == 183
    !insertmacro SetupError "$(SetupBusy)" 1618
  ${EndIf}
  Call NuvoraProbe
  ${If} $Relation != "fresh"
    StrCpy $INSTDIR $InstalledFolder
  ${EndIf}
  StrCpy $FirstVersion $InstalledVersion
  StrCpy $FirstFolder $InstalledFolder
  StrCpy $DesktopShortcut ${BST_CHECKED}
  StrCpy $StartMenuShortcut ${BST_CHECKED}
  StrCpy $Action "keep"
  ${If} $Relation == "same"
    ${If} ${Silent}
      !insertmacro SetupError "$(SilentSame)" 1638
    ${EndIf}
  ${EndIf}
FunctionEnd

Function NuvoraDirectoryPage
  # Updates and reinstalls use the registered folder, including custom locations.
  ${If} $Relation != "fresh"
    Abort
  ${EndIf}
  !insertmacro NuvoraWizardPage "$(InstallLocation)" "$(InstallLocationDetail)"
  ${NSD_CreateLabel} 10u 16u 92% 16u "$(InstallLocation)"
  Pop $0
  SetCtlColors $0 191919 FFFFFF
  ${NSD_CreateDirRequest} 10u 36u 68% 15u "$INSTDIR"
  Pop $WizardPath
  ${NSD_CreateButton} 75% 35u 21% 17u "$(ChooseFolder)"
  Pop $0
  ${NSD_OnClick} $0 NuvoraBrowse
  ${NSD_CreateButton} 10u 62u 40% 17u "$(UseDefault)"
  Pop $0
  ${NSD_OnClick} $0 NuvoraUseDefault
  nsDialogs::Show
FunctionEnd

Function NuvoraUseDefault
  Pop $0
  ${NSD_SetText} $WizardPath "$LOCALAPPDATA\Programs\${SHORTCUT}"
FunctionEnd

# Input $0 is a normalized local path. Output $0 is the proposed destination.
# Leave empty folders alone. Never turn a shared parent into the app folder.
Function NuvoraSuggestFolder
  StrCpy $1 $0 1 -1
  ${If} $1 == "\"
    StrCpy $0 $0 -1
  ${EndIf}
  StrLen $1 $0
  ${If} $1 == 2
    StrCpy $0 "$0\${SHORTCUT}"
    Return
  ${EndIf}
  ${DirState} "$0" $1
  ${If} $1 == 1
    ${GetFileName} "$0" $1
    ${If} $1 != "${SHORTCUT}"
    ${AndIf} $1 != "${PRODUCT}"
    ${AndIfNot} ${FileExists} "$0\${APP_EXE}"
      StrCpy $0 "$0\${SHORTCUT}"
    ${EndIf}
  ${EndIf}
FunctionEnd

Function NuvoraBrowse
  Pop $0
  ${NSD_GetText} $WizardPath $1
  nsDialogs::SelectFolderDialog "$(InstallLocation)" "$1"
  Pop $0
  ${If} $0 != error
    Call NuvoraSuggestFolder
    ${NSD_SetText} $WizardPath "$0"
  ${EndIf}
FunctionEnd

!macro InstallParentPath
  ${GetParent} "$INSTDIR" $InstallParent
  # GetParent returns D: for D:\App. D: alone is drive-relative on Windows.
  StrLen $0 $InstallParent
  ${If} $0 == 2
    StrCpy $InstallParent "$InstallParent\"
  ${EndIf}
!macroend

Function NuvoraDirectoryLeave
  # Read the unmodified input before NSIS sanitizes special path variables.
  ${NSD_GetText} $WizardPath $2
  StrCpy $1 $2 2 1
  ${If} $1 != ":\"
  ${AndIf} $1 != ":/"
    MessageBox MB_OK|MB_ICONSTOP "$(InvalidDirectory)"
    Abort
  ${EndIf}
  System::Call 'kernel32::GetFullPathNameW(w r2, i ${NSIS_MAX_STRLEN}, w .r0, p 0) i.r1'
  ${If} $1 == 0
  ${OrIf} $1 >= ${NSIS_MAX_STRLEN}
    MessageBox MB_OK|MB_ICONSTOP "$(InvalidDirectory)"
    Abort
  ${EndIf}
  StrCpy $2 $0
  Call NuvoraSuggestFolder
  StrCpy $INSTDIR $0
  ${If} $INSTDIR == ""
  ${OrIf} $INSTDIR != $0
    MessageBox MB_OK|MB_ICONSTOP "$(InvalidDirectory)"
    Abort
  ${EndIf}
  ${DirState} "$INSTDIR" $1
  ${If} $1 == 1
    MessageBox MB_OK|MB_ICONSTOP "$(UnregisteredFolder)"
    Abort
  ${EndIf}
  ${If} $2 != "$INSTDIR"
  ${AndIf} $2 != "$INSTDIR\"
    MessageBox MB_YESNO|MB_ICONQUESTION "$(UseChild)" IDYES use_child
    Abort
use_child:
  ${EndIf}
  ${NSD_SetText} $WizardPath "$INSTDIR"
  # Include the longest bundled filename and the staging subfolder in MAX_PATH.
  !insertmacro InstallParentPath
  StrLen $0 "$INSTDIR"
  StrLen $1 "$InstallParent\nswFFFF.tmp"
  ${If} $0 > 163
  ${OrIf} $1 > 163
    MessageBox MB_OK|MB_ICONSTOP "$(LongPath)"
    Abort
  ${EndIf}
  # Probe the nearest existing parent without creating the chosen folder.
  ${Do}
    ${If} ${FileExists} "$InstallParent\*.*"
      ${ExitDo}
    ${EndIf}
    StrLen $1 $InstallParent
    ${If} $1 <= 3
      ${ExitDo}
    ${EndIf}
    ${GetParent} "$InstallParent" $InstallParent
    StrLen $1 $InstallParent
    ${If} $1 == 2
      StrCpy $InstallParent "$InstallParent\"
    ${EndIf}
  ${Loop}
  ClearErrors
  GetTempFileName $0 "$InstallParent"
  ${If} ${Errors}
    MessageBox MB_OK|MB_ICONSTOP "$(NoWrite)"
    Abort
  ${EndIf}
  Delete "$0"
FunctionEnd

Function NuvoraShortcutPage
  !insertmacro NuvoraWizardPage "$(ShortcutHeader)" "$(ShortcutSubheader)"
  ${NSD_CreateCheckbox} 6u 12u 100% 18u "$(DesktopShortcutLabel)"
  Pop $DesktopOption
  ${NSD_SetState} $DesktopOption $DesktopShortcut
  ${NSD_CreateCheckbox} 6u 38u 100% 18u "$(StartMenuShortcutLabel)"
  Pop $StartMenuOption
  ${NSD_SetState} $StartMenuOption $StartMenuShortcut
  nsDialogs::Show
FunctionEnd

Function NuvoraShortcutLeave
  ${NSD_GetState} $DesktopOption $DesktopShortcut
  ${NSD_GetState} $StartMenuOption $StartMenuShortcut
FunctionEnd

Function NuvoraModePage
  ${If} $Relation == "fresh"
    Abort
  ${EndIf}
  !insertmacro NuvoraWizardPage "$(ModeHeader)" "$(ModeSubheader)"
  ${NSD_CreateLabel} 0u 0u 100% 15u "$(VersionChanges)"
  Pop $0
  ${If} $Relation == "upgrade"
    ${NSD_CreateRadioButton} 6u 23u 100% 17u "$(KeepData)"
    Pop $KeepOption
    ${NSD_Check} $KeepOption
    ${NSD_CreateRadioButton} 6u 45u 100% 17u "$(EraseInstall)"
    Pop $CleanOption
  ${Else}
    ${NSD_CreateRadioButton} 6u 23u 100% 17u "$(RepairInstall)"
    Pop $KeepOption
    ${NSD_Check} $KeepOption
    ${NSD_CreateRadioButton} 6u 45u 100% 17u "$(EraseReinstall)"
    Pop $CleanOption
  ${EndIf}
  ${NSD_CreateLabel} 0u 72u 100% 22u "$(EraseDescription)"
  Pop $0
  nsDialogs::Show
FunctionEnd

!macro DefineCustomHomeCheck prefix
Function ${prefix}NuvoraFindCustomHome
  StrCpy $CustomWorkspace 0
  ReadEnvStr $ClearHome "NUVORA_HOME"
  Call ${prefix}NuvoraCompareHome
  ReadRegStr $ClearHome HKCU "Environment" "NUVORA_HOME"
  Call ${prefix}NuvoraCompareHome
  ReadRegStr $ClearHome HKLM "SYSTEM\CurrentControlSet\Control\Session Manager\Environment" "NUVORA_HOME"
  Call ${prefix}NuvoraCompareHome
FunctionEnd

Function ${prefix}NuvoraCompareHome
  ${If} $ClearHome != ""
    ExpandEnvStrings $ClearHome "$ClearHome"
    System::Call 'kernel32::GetFullPathNameW(w "$ClearHome", i ${NSIS_MAX_STRLEN}, w .r0, p 0) i.r1'
    ${If} $1 == 0
    ${OrIf} $1 >= ${NSIS_MAX_STRLEN}
    ${OrIf} $0 != "$PROFILE\.nuvora-code"
      StrCpy $CustomWorkspace 1
    ${EndIf}
  ${EndIf}
FunctionEnd
!macroend

!insertmacro DefineCustomHomeCheck ""
!insertmacro DefineCustomHomeCheck "un."

Function NuvoraCheckDefaultHome
  Call NuvoraFindCustomHome
  ${If} $CustomWorkspace == 1
    MessageBox MB_OK|MB_ICONSTOP "$(CustomHome)" /SD IDOK
    Abort
  ${EndIf}
FunctionEnd

Function NuvoraModeLeave
  ${NSD_GetState} $CleanOption $0
  ${If} $0 == ${BST_CHECKED}
    Call NuvoraCheckDefaultHome
    MessageBox MB_YESNO|MB_ICONEXCLAMATION|MB_DEFBUTTON2 "$(EraseConfirm)" IDYES confirmed
    Abort
confirmed:
    StrCpy $Action "clean"
  ${Else}
    StrCpy $Action "keep"
  ${EndIf}
FunctionEnd

# PROCESSENTRY32W contains one pointer. These constants cover both NSIS stub widths.
!if ${NSIS_PTR_SIZE} == 4
  !define PROCESSENTRY_SIZE 556
  !define PROCESSENTRY_EXE 36
!else
  !define PROCESSENTRY_SIZE 568
  !define PROCESSENTRY_EXE 44
!endif

!macro DefineRunningCheck prefix
Function ${prefix}NuvoraCheckRunning
check_again:
  System::Call 'kernel32::CreateToolhelp32Snapshot(i 2, i 0) p.r2'
  ${If} $2 == -1
    !insertmacro SetupError "$(ProcessUnknown)" 1603
  ${EndIf}
  System::Alloc ${PROCESSENTRY_SIZE}
  Pop $3
  ${If} $3 == 0
    System::Call 'kernel32::CloseHandle(p r2)'
    !insertmacro SetupError "$(ProcessUnknown)" 1603
  ${EndIf}
  StrCpy $6 0
  ${IntPtrOp} $5 $3 + ${PROCESSENTRY_EXE}
  System::Call '*$3(i ${PROCESSENTRY_SIZE})'
  System::Call 'kernel32::Process32FirstW(p r2, p r3) i.r4 ?e'
  Pop $7
  ${While} $4 != 0
    System::Call '*$5(&w260 .r0)'
    ${If} $0 == "${APP_EXE}"
      StrCpy $6 1
      ${ExitWhile}
    ${EndIf}
    System::Call 'kernel32::Process32NextW(p r2, p r3) i.r4 ?e'
    Pop $7
  ${EndWhile}
  System::Free $3
  System::Call 'kernel32::CloseHandle(p r2)'
  ${If} $6 == 1
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(CloseApplication)" /SD IDCANCEL IDRETRY check_again
    SetErrorLevel 1602
    Quit
  ${EndIf}
  # ERROR_NO_MORE_FILES ends a successful enumeration.
  ${If} $7 != 18
    !insertmacro SetupError "$(ProcessUnknown)" 1603
  ${EndIf}
FunctionEnd
!macroend

!insertmacro DefineRunningCheck ""
!insertmacro DefineRunningCheck "un."

Section "Narrow Signal"
  Call NuvoraProbe
  ${If} $FirstVersion != $InstalledVersion
  ${OrIf} $FirstFolder != $InstalledFolder
    !insertmacro SetupError "$(ChangedInstall)" 1603
  ${EndIf}
  ${If} $Relation != "fresh"
  ${AndIf} $INSTDIR != $InstalledFolder
    !insertmacro SetupError "$(ChangedInstall)" 1603
  ${EndIf}
  ${If} $Relation == "same"
  ${AndIf} ${Silent}
    !insertmacro SetupError "$(SilentSame)" 1638
  ${EndIf}
  ${If} $Relation != "fresh"
    Call NuvoraCheckRunning
  ${EndIf}
  ${If} $Action == "clean"
    Call NuvoraCheckDefaultHome
  ${EndIf}

  # Staging beside the chosen folder also supports installation on another drive.
  !insertmacro InstallParentPath
  ClearErrors
  CreateDirectory "$InstallParent"
  GetTempFileName $Stage "$InstallParent"
  ${If} ${Errors}
    !insertmacro SetupError "$(CannotStage)" 1603
  ${EndIf}
  Delete "$Stage"
  StrCpy $BackupDir "$Stage.old"
  SetOutPath "$Stage"
  ${If} ${Errors}
    !insertmacro SetupError "$(CannotStage)" 1603
  ${EndIf}
  ClearErrors
  File /r "${PAYLOAD_GLOB}"
  # Pinned copies of old shortcuts can still reference the standalone icon.
  File /oname=$Stage\${LEGACY_ICON} "${APP_ICON}"
  WriteUninstaller "$Stage\${UNINSTALL_EXE}"
  ${If} ${Errors}
    SetOutPath "$TEMP"
    RMDir /r "$Stage"
    !insertmacro SetupError "$(CannotStage)" 1603
  ${EndIf}

  ${If} $Relation == "fresh"
    !insertmacro RunData "$Stage" "target" "$INSTDIR"
  ${Else}
    !insertmacro RunData "$Stage" "program" "$INSTDIR"
  ${EndIf}
  ${If} $ToolExit != 0
    SetOutPath "$TEMP"
    RMDir /r "$Stage"
    !insertmacro SetupError "$(CannotSwap)$\r$\n$ToolOutput" 1603
  ${EndIf}
  ${If} $Action == "clean"
    !insertmacro RunData "$Stage" "prepare" ""
    ${If} $ToolExit != 0
      SetOutPath "$TEMP"
      RMDir /r "$Stage"
      !insertmacro SetupError "$(CannotCheckData)$\r$\n$ToolOutput" 1603
    ${EndIf}
  ${Else}
    !insertmacro RunData "$Stage" "recover" ""
    ${If} $ToolExit != 0
    ${AndIf} $ToolExit != 2
      SetOutPath "$TEMP"
      RMDir /r "$Stage"
      !insertmacro SetupError "$(CannotCheckData)$\r$\n$ToolOutput" 1603
    ${EndIf}
  ${EndIf}

  SetOutPath "$TEMP"
  StrCpy $Existed 0
  ${If} ${FileExists} "$INSTDIR\*.*"
    ClearErrors
    Rename "$INSTDIR" "$BackupDir"
    ${If} ${Errors}
      RMDir /r "$Stage"
      !insertmacro SetupError "$(CannotSwap)" 1603
    ${EndIf}
    StrCpy $Existed 1
  ${EndIf}
  ClearErrors
  Rename "$Stage" "$INSTDIR"
  ${If} ${Errors}
    Call NuvoraRestoreProgram
    RMDir /r "$Stage"
    !insertmacro SetupError "$(CannotSwap)" 1603
  ${EndIf}

  ${If} $Action == "clean"
    !insertmacro RunData "$INSTDIR" "reset" "$INSTDIR"
    ${If} $ToolExit == 2
      MessageBox MB_OK|MB_ICONEXCLAMATION "$(Leftovers)"
    ${ElseIf} $ToolExit != 0
      SetOutPath "$TEMP"
      ClearErrors
      Rename "$INSTDIR" "$Stage"
      ${If} ${Errors}
        !insertmacro SetupError "$(CannotReset)$\r$\n$(CannotRecover)$\r$\n$ToolOutput" 1603
      ${EndIf}
      Call NuvoraRestoreProgram
      RMDir /r "$Stage"
      !insertmacro SetupError "$(CannotReset)$\r$\n$ToolOutput" 1603
    ${EndIf}
  ${EndIf}

  WriteRegStr HKCU "${INSTALL_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayName" "${PRODUCT}"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayVersion" "${APP_VERSION}"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "Publisher" "Narrow Signal contributors"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayIcon" "$INSTDIR\${APP_EXE},0"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "UninstallString" '"$INSTDIR\${UNINSTALL_EXE}"'
  WriteRegStr HKCU "${UNINSTALL_KEY}" "QuietUninstallString" '"$INSTDIR\${UNINSTALL_EXE}" /S'
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoRepair" 1

  SetOutPath "$INSTDIR"
  !insertmacro RememberAppTarget
  !insertmacro RemoveLegacyLinks
  ${If} $DesktopShortcut == ${BST_CHECKED}
    CreateDirectory "$DESKTOP"
    !insertmacro InstallAppLink "$DESKTOP\${SHORTCUT}.lnk"
  ${Else}
    !insertmacro RemoveOwnedLink "$DESKTOP\${SHORTCUT}.lnk"
  ${EndIf}
  ${If} $StartMenuShortcut == ${BST_CHECKED}
    CreateDirectory "$SMPROGRAMS"
    !insertmacro InstallAppLink "$SMPROGRAMS\${PRODUCT}.lnk"
  ${Else}
    !insertmacro RemoveOwnedLink "$SMPROGRAMS\${PRODUCT}.lnk"
  ${EndIf}
  SetOutPath "$TEMP"
  ${If} $Existed == 1
    RMDir /r "$BackupDir"
  ${EndIf}
SectionEnd

Function NuvoraRestoreProgram
  ${If} $Existed == 1
    ClearErrors
    Rename "$BackupDir" "$INSTDIR"
    ${If} ${Errors}
      !insertmacro SetupError "$(CannotRecover)" 1603
    ${EndIf}
  ${EndIf}
FunctionEnd

Function un.NuvoraDataPage
  !insertmacro NuvoraWizardPage "$(UninstallData)" "$(UninstallDataDetail)"
  ${NSD_CreateLabel} 0u 0u 100% 30u "$(UninstallKeep)"
  Pop $0
  ${NSD_CreateCheckbox} 0u 38u 100% 20u "$(UninstallPurge)"
  Pop $CleanOption
  ${If} $Action == "uninstall-purge"
    ${NSD_Check} $CleanOption
  ${EndIf}
  Call un.NuvoraFindCustomHome
  ${If} $CustomWorkspace == 1
    ${NSD_Uncheck} $CleanOption
    EnableWindow $CleanOption 0
    ${NSD_CreateLabel} 0u 66u 100% 24u "$(UninstallCustom)"
    Pop $0
  ${EndIf}
  nsDialogs::Show
FunctionEnd

Function un.NuvoraDataLeave
  StrCpy $Action "uninstall-keep"
  ${NSD_GetState} $CleanOption $0
  ${If} $0 == ${BST_CHECKED}
    MessageBox MB_YESNO|MB_ICONEXCLAMATION|MB_DEFBUTTON2 "$(EraseConfirm)" IDYES confirmed
    Abort
confirmed:
    StrCpy $Action "uninstall-purge"
  ${EndIf}
FunctionEnd

Function un.onInit
  SetRegView 64
  SetShellVarContext current
  System::Call 'kernel32::CreateMutexW(p 0, i 0, w "${GUID}") p.r0 ?e'
  Pop $1
  StrCpy $SetupMutex $0
  ${If} $SetupMutex == 0
  ${OrIf} $1 == 183
    !insertmacro SetupError "$(SetupBusy)" 1618
  ${EndIf}
  ReadRegStr $0 HKCU "${INSTALL_KEY}" "InstallLocation"
  ${If} $0 == ""
    ReadRegStr $0 HKCU "${UNINSTALL_KEY}" "InstallLocation"
  ${EndIf}
  ${If} $0 == ""
    !insertmacro SetupError "$(CannotUninstall)" 1603
  ${EndIf}
  GetFullPathName $0 "$0"
  GetFullPathName $INSTDIR "$INSTDIR"
  ${If} $0 != "$INSTDIR"
    !insertmacro SetupError "$(CannotUninstall)" 1603
  ${EndIf}
  StrCpy $Action "uninstall-keep"
  ${If} ${Silent}
    ${un.GetParameters} $0
    ClearErrors
    ${un.GetOptions} $0 "/PURGE" $1
    ${IfNot} ${Errors}
    ${AndIf} $1 == ""
      StrCpy $Action "uninstall-purge"
    ${EndIf}
  ${EndIf}
FunctionEnd

Section "Uninstall"
  Call un.NuvoraCheckRunning
  ${If} $Action == "uninstall-purge"
    Call un.NuvoraFindCustomHome
    ${If} $CustomWorkspace == 1
      StrCpy $Action "uninstall-keep"
    ${EndIf}
  ${EndIf}
  !insertmacro RunData "$INSTDIR" "program" "$INSTDIR"
  ${If} $ToolExit != 0
    !insertmacro SetupError "$(CannotUninstall)$\r$\n$ToolOutput" 1603
  ${EndIf}

  !insertmacro RememberAppTarget
  # Move the program directory before touching data or startup registrations.
  # A locked target leaves the registered installation and user files intact.
  !insertmacro InstallParentPath
  ClearErrors
  GetTempFileName $BackupDir "$InstallParent"
  ${If} ${Errors}
    !insertmacro SetupError "$(CannotUninstall)" 1603
  ${EndIf}
  Delete "$BackupDir"
  SetOutPath "$TEMP"
  ClearErrors
  Rename "$INSTDIR" "$BackupDir"
  ${If} ${Errors}
    !insertmacro SetupError "$(CannotUninstall)" 1603
  ${EndIf}

  !insertmacro RunData "$BackupDir" "$Action" "$INSTDIR"
  ${If} $ToolExit != 0
  ${AndIf} $ToolExit != 2
    ClearErrors
    Rename "$BackupDir" "$INSTDIR"
    ${If} ${Errors}
      !insertmacro SetupError "$(CannotRecover)$\r$\n$ToolOutput" 1603
    ${EndIf}
    !insertmacro SetupError "$(CannotUninstall)$\r$\n$ToolOutput" 1603
  ${EndIf}
  ClearErrors
  RMDir /r "$BackupDir"
  ${If} ${Errors}
    StrCpy $ToolOutput "$ToolOutput$\r$\n$(ProgramLeftovers)"
    StrCpy $ToolExit 2
  ${EndIf}
  ${If} $ToolExit == 2
  ${AndIfNot} ${Silent}
    MessageBox MB_OK|MB_ICONEXCLAMATION "$(Leftovers)"
  ${EndIf}
  !insertmacro RemoveLegacyLinks
  !insertmacro RemoveOwnedLink "$SMPROGRAMS\${PRODUCT}.lnk"
  !insertmacro RemoveOwnedLink "$DESKTOP\${SHORTCUT}.lnk"
  DeleteRegKey HKCU "${UNINSTALL_KEY}"
  DeleteRegKey HKCU "${INSTALL_KEY}"
SectionEnd
