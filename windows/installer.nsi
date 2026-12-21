# -*- coding: utf-8 -*-
Target amd64-unicode
Unicode true
ManifestDPIAware true
RequestExecutionLevel user
SetCompressor /SOLID lzma
SetCompressorDictSize 32
SetOverwrite on
ShowInstDetails nevershow
ShowUninstDetails hide
!addplugindir /amd64-unicode "${SETUP_PLUGINS}"
ReserveFile /plugin NarrowSetup.dll
ReserveFile "${DATA_TOOL}"

!include "MUI2.nsh"
!include "FileFunc.nsh"
!include "LogicLib.nsh"
!include "WordFunc.nsh"
!include "StrFunc.nsh"
!include "nsDialogs.nsh"
!include "x64.nsh"
!include "Win\WinError.nsh"
!include "Win\WinNT.nsh"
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
!define MUI_CUSTOMFUNCTION_UNGUIINIT un.NuvoraWizardInit
Page custom NuvoraSetupPage NuvoraSetupLeave
!define MUI_PAGE_CUSTOMFUNCTION_SHOW NuvoraProgressPage
!insertmacro MUI_PAGE_INSTFILES
Page custom NuvoraFinishPage NuvoraFinishLeave
UninstPage custom un.NuvoraWelcomePage
UninstPage custom un.NuvoraDataPage un.NuvoraDataLeave
!insertmacro MUI_UNPAGE_INSTFILES
UninstPage custom un.NuvoraFinishPage
!insertmacro MUI_LANGUAGE "English"

LangString Need64 ${LANG_ENGLISH} "This installer requires 64-bit Windows."
LangString SetupBusy ${LANG_ENGLISH} "Another Narrow Signal installer is running."
LangString MachineInstall ${LANG_ENGLISH} "Narrow Signal is installed for all users. Uninstall that copy first to switch to a current-user installation. The existing uninstaller can retain your data."
LangString LegacyInstall ${LANG_ENGLISH} "The existing installation record or location is unsupported. Use its uninstaller to keep your data before running this setup."
LangString UnregisteredFolder ${LANG_ENGLISH} "The selected folder $INSTDIR is not empty. Choose a separate, empty application folder."
LangString Downgrade ${LANG_ENGLISH} "Version $InstalledVersion is newer than this package. Use Setup for that version or a later version."
LangString SilentSame ${LANG_ENGLISH} "This version is installed. Open Setup and choose Repair now."
LangString EraseConfirm ${LANG_ENGLISH} "Delete the local data in these folders?$\r$\n$\r$\n$PROFILE\.nuvora-code$\r$\n$APPDATA\Nuvora Code$\r$\n$APPDATA\nuvora-code"
LangString CustomHome ${LANG_ENGLISH} "Your data is in a custom workspace. Setup can only clear the default workspace. Clear the reset checkbox to continue."
LangString ChangedInstall ${LANG_ENGLISH} "The existing installation changed. Close this setup and run it again."
Var RunningPID
LangString CloseApplication ${LANG_ENGLISH} "Narrow Signal is using this installation (PID $RunningPID). Exit it, then select Retry.$\r$\n$INSTDIR\${APP_EXE}"
LangString ProcessUnknown ${LANG_ENGLISH} "Windows could not check which apps are running. Select Retry to check again."
LangString ProgramLocked ${LANG_ENGLISH} "Another program has locked this file. Wait for it to be released, then retry.$\r$\n$INSTDIR\${APP_EXE}"
LangString CannotStage ${LANG_ENGLISH} "Setup could not prepare the program files. Check free space and access to the install folder."
Var MoveError
LangString CannotVerify ${LANG_ENGLISH} "Setup could not verify the installation folder.$\r$\n$INSTDIR"
LangString CannotSwap ${LANG_ENGLISH} "Windows could not move the program folder (error $MoveError). Close any apps using this folder and check that you can make changes here.$\r$\n$INSTDIR"
LangString CannotRecover ${LANG_ENGLISH} "Setup could not restore the previous program folder. Its files are still in $BackupDir."
LangString CannotCheckData ${LANG_ENGLISH} "Could not access local data. Check the data folders and try again."
LangString CannotReset ${LANG_ENGLISH} "Setup could not finish the reset. Any recoverable data moves were rolled back."
LangString Leftovers ${LANG_ENGLISH} "Setup finished. Some files still need to be cleaned up.$\r$\n$ToolOutput"
LangString UninstallData ${LANG_ENGLISH} "Local data"
LangString UninstallDataDetail ${LANG_ENGLISH} "Choose whether to keep your conversations and settings."
LangString UninstallPurge ${LANG_ENGLISH} "Clear local conversations, settings and saved model keys"
LangString UninstallKeep ${LANG_ENGLISH} "By default, uninstall keeps personal data and removes this installation, its shortcuts, caches and scheduled tasks."
LangString UninstallCustom ${LANG_ENGLISH} "This installation uses a custom workspace. Its data and model keys will be kept."
LangString CannotUninstall ${LANG_ENGLISH} "Setup could not remove the installation safely. Close Narrow Signal and verify the program directory."
LangString ProgramLeftovers ${LANG_ENGLISH} "Old program files are still in $BackupDir."
LangString InvalidDirectory ${LANG_ENGLISH} "Choose an empty folder on a local drive, outside Windows and your app data."
LangString FileInPath ${LANG_ENGLISH} "This is a file. Choose a folder or enter a different name.$\r$\n$InstallParent"
LangString RemoveWelcome ${LANG_ENGLISH} "Uninstall Narrow Signal"
LangString RemoveWelcomeDetail ${LANG_ENGLISH} "Remove this copy of Narrow Signal. Your conversations and settings are kept by default."
LangString RemoveComplete ${LANG_ENGLISH} "Narrow Signal was removed"
LangString RemoveCompleteDetail ${LANG_ENGLISH} "Uninstall finished. Any cleanup items that need attention were shown during removal."
LangString InstallLocation ${LANG_ENGLISH} "Install location"
LangString ChooseFolder ${LANG_ENGLISH} "Browse…"

LangString UseChild ${LANG_ENGLISH} "Use this separate folder to keep existing files untouched?$\r$\n$INSTDIR"
LangString NoWrite ${LANG_ENGLISH} "Setup cannot write to $InstallParent. Choose a writable location or restore the default."
LangString LongPath ${LANG_ENGLISH} "Choose a shorter folder so all program files fit the Windows installer path limit."

Var InstalledVersion
Var InstalledFolder
Var FirstVersion
Var FirstFolder
Var Relation
Var Action
Var ClearHome
Var CustomWorkspace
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
Var WizardHeading

Function un.NuvoraWizardInit
  CreateFont $WizardHeading "$(^Font)" 17 600
FunctionEnd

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

Function un.NuvoraWelcomePage
  !insertmacro NuvoraSummary "$(RemoveWelcome)" "$(RemoveWelcomeDetail)"
  nsDialogs::Show
FunctionEnd

Function un.NuvoraFinishPage
  !insertmacro NuvoraSummary "$(RemoveComplete)" "$(RemoveCompleteDetail)"
  nsDialogs::Show
FunctionEnd

# MessageBox uses the Windows display language for its buttons even when
# Setup has only one language. Pass LANG_ENGLISH to MessageBoxExW explicitly.
!define SETUP_STOP    0x10  # MB_OK | MB_ICONERROR
!define SETUP_WARNING 0x30  # MB_OK | MB_ICONWARNING
!define SETUP_RETRY   0x35  # MB_RETRYCANCEL | MB_ICONWARNING
!define SETUP_ASK     0x24  # MB_YESNO | MB_ICONQUESTION
!define SETUP_ERASE   0x134 # MB_YESNO | MB_ICONWARNING | MB_DEFBUTTON2
!define SETUP_IDYES   6
!define SETUP_IDRETRY 4
Var DialogResult

!macro SetupMessage flags text
  # No implicit consent on a failed call or during silent installation.
  StrCpy $DialogResult 0
  ${IfNot} ${Silent}
    Push $0
    StrCpy $0 "${text}"
    System::Call 'user32::MessageBoxExW(p $HWNDPARENT, w r0, w "${PRODUCT}", i ${flags}, i ${LANG_ENGLISH}) i.r0'
    StrCpy $DialogResult $0
    Pop $0
  ${EndIf}
!macroend

!macro SetupError message code
  !insertmacro SetupMessage ${SETUP_STOP} "${message}"
  SetErrorLevel ${code}
  Quit
!macroend

!macro RunData host action arg
  # The validation process must not inherit a working directory we will rename.
  SetOutPath "$TEMP"
  InitPluginsDir
  File /oname=$PLUGINSDIR\nuvora-data-reset.mjs "${DATA_TOOL}"
  System::Call 'kernel32::SetEnvironmentVariableW(w "ELECTRON_RUN_AS_NODE", w "1") i'
  nsExec::ExecToStack /TIMEOUT=60000 '"${host}\${APP_EXE}" --no-warnings "$PLUGINSDIR\nuvora-data-reset.mjs" "${action}" "${arg}"'
  Pop $ToolExit
  Pop $ToolOutput
  System::Call 'kernel32::SetEnvironmentVariableW(w "ELECTRON_RUN_AS_NODE", p 0) i'
!macroend

# A just-exited validation process or file scanner can briefly prevent a
# directory rename on Windows. Retry only lock-related errors, for up to 6 s.
# MoveFileW never replaces a destination that appeared during the wait.
!macro MoveProgramFolder source destination
  Push $0
  Push $1
  Push $2
  StrCpy $2 0
  ${Do}
    System::Call 'kernel32::MoveFileW(w "${source}", w "${destination}") i.r0 ?e'
    Pop $1
    ${If} $0 != 0
      ClearErrors
      ${ExitDo}
    ${EndIf}
    ${If} $2 < 24
      ${If} $1 == ${ERROR_ACCESS_DENIED}
      ${OrIf} $1 == ${ERROR_SHARING_VIOLATION}
      ${OrIf} $1 == ${ERROR_LOCK_VIOLATION}
      ${OrIf} $1 == ${ERROR_CURRENT_DIRECTORY}
      ${OrIf} $1 == ${ERROR_BUSY}
        Sleep 250
        IntOp $2 $2 + 1
        ${Continue}
      ${EndIf}
    ${EndIf}
    # A successful rollback must not mask the original Windows error.
    StrCpy $MoveError $1
    SetErrors
    ${ExitDo}
  ${Loop}
  Pop $2
  Pop $1
  Pop $0
!macroend

!include "setup-ui.nsh"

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

# NSIS and its section worker can show native dialogs on separate threads.
# Keep their UI language local to Setup, independent of the Windows profile.
!macro SetupEnglish
  System::Call 'kernel32::SetThreadUILanguage(i ${LANG_ENGLISH}) i'
!macroend

Function .onInit
  !insertmacro SetupEnglish
  SetAutoClose true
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
  ${ElseIf} $INSTDIR == ""
    # NSIS strips a rejected /D= from $CMDLINE and ignores a quoted "/D=...".
    # In either case an explicit request must never become a default install.
    System::Call 'kernel32::GetCommandLineW() w.r0'
    ${StrStr} $1 $0 "/D="
    ${If} $1 != ""
      ${If} ${Silent}
        !insertmacro SetupError "$(InvalidDirectory)" 1603
      ${EndIf}
      # Interactive setup leaves the field empty for the user to correct.
    ${Else}
      StrCpy $INSTDIR "$LOCALAPPDATA\Programs\${SHORTCUT}"
    ${EndIf}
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
  NarrowSetup::Browse /NOUNLOAD "$1"
  Pop $0
  ${If} $0 != ""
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

!macro DirectoryError message
  !insertmacro SetupMessage ${SETUP_STOP} "${message}"
  System::Call 'user32::IsWindowVisible(p $WizardPath) i.r0'
  ${If} $0 == 0
    NarrowSetup::Toggle /NOUNLOAD
  ${EndIf}
  ${NSD_SetFocus} $WizardPath
  SendMessage $WizardPath ${EM_SETSEL} 0 -1
  Abort
!macroend

Function NuvoraDirectoryLeave
  # Read the unmodified input before NSIS sanitizes special path variables.
  ${NSD_GetText} $WizardPath $2
  StrCpy $1 $2 2 1
  ${If} $1 != ":\"
  ${AndIf} $1 != ":/"
    !insertmacro DirectoryError "$(InvalidDirectory)"
  ${EndIf}
  System::Call 'kernel32::GetFullPathNameW(w r2, i ${NSIS_MAX_STRLEN}, w .r0, p 0) i.r1'
  ${If} $1 == 0
  ${OrIf} $1 >= ${NSIS_MAX_STRLEN}
    !insertmacro DirectoryError "$(InvalidDirectory)"
  ${EndIf}
  StrCpy $2 $0
  Call NuvoraSuggestFolder
  StrCpy $INSTDIR $0
  ${If} $INSTDIR == ""
  ${OrIf} $INSTDIR != $0
    !insertmacro DirectoryError "$(InvalidDirectory)"
  ${EndIf}
  ${DirState} "$INSTDIR" $1
  ${If} $1 == 1
    !insertmacro DirectoryError "$(UnregisteredFolder)"
  ${EndIf}
  ${If} $2 != "$INSTDIR"
  ${AndIf} $2 != "$INSTDIR\"
    !insertmacro SetupMessage ${SETUP_ASK} "$(UseChild)"
    StrCmp $DialogResult ${SETUP_IDYES} use_child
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
    !insertmacro DirectoryError "$(LongPath)"
  ${EndIf}
  # A missing directory is fine, but a file anywhere in the requested path
  # must be corrected on this page, before extracting the application.
  StrCpy $InstallParent "$INSTDIR"
  ${Do}
    System::Call 'kernel32::GetFileAttributesW(w "$InstallParent") i.r0 ?e'
    Pop $1
    ${If} $0 != -1
      IntOp $1 $0 & ${FILE_ATTRIBUTE_DIRECTORY}
      ${If} $1 == 0
        !insertmacro DirectoryError "$(FileInPath)"
      ${EndIf}
      ${If} $InstallParent != $INSTDIR
        ${ExitDo}
      ${EndIf}
    ${ElseIf} $1 == ${ERROR_ACCESS_DENIED}
      !insertmacro DirectoryError "$(NoWrite)"
    ${ElseIf} $1 != ${ERROR_FILE_NOT_FOUND}
    ${AndIf} $1 != ${ERROR_PATH_NOT_FOUND}
      !insertmacro DirectoryError "$(InvalidDirectory)"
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
    !insertmacro DirectoryError "$(NoWrite)"
  ${EndIf}
  Delete "$0"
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
    !insertmacro SetupMessage ${SETUP_STOP} "$(CustomHome)"
    Abort
  ${EndIf}
FunctionEnd

Function NuvoraModeLeave
  ${NSD_GetState} $CleanOption $0
  ${If} $0 == ${BST_CHECKED}
    Call NuvoraCheckDefaultHome
    !insertmacro SetupMessage ${SETUP_ERASE} "$(EraseConfirm)"
    StrCmp $DialogResult ${SETUP_IDYES} confirmed
    Abort
confirmed:
    StrCpy $Action "clean"
  ${Else}
    StrCpy $Action "keep"
  ${EndIf}
FunctionEnd

!include "setup-running.nsh"
!insertmacro DefineRunningCheck ""
!insertmacro DefineRunningCheck "un."

Section "Narrow Signal"
  !insertmacro SetupEnglish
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
    RMDir /r "$Stage"
    !insertmacro SetupError "$(CannotVerify)$\r$\n$ToolOutput" 1603
  ${EndIf}
  ${If} $Action == "clean"
    !insertmacro RunData "$Stage" "prepare" ""
    ${If} $ToolExit != 0
      RMDir /r "$Stage"
      !insertmacro SetupError "$(CannotCheckData)$\r$\n$ToolOutput" 1603
    ${EndIf}
  ${Else}
    !insertmacro RunData "$Stage" "recover" ""
    ${If} $ToolExit != 0
    ${AndIf} $ToolExit != 2
      RMDir /r "$Stage"
      !insertmacro SetupError "$(CannotCheckData)$\r$\n$ToolOutput" 1603
    ${EndIf}
  ${EndIf}

  # A scheduled launch or a manual restart may occur during extraction.
  ${If} $Relation != "fresh"
    Call NuvoraCheckRunning
  ${EndIf}
  StrCpy $Existed 0
  ${If} ${FileExists} "$INSTDIR\*.*"
    !insertmacro MoveProgramFolder "$INSTDIR" "$BackupDir"
    ${If} ${Errors}
      RMDir /r "$Stage"
      !insertmacro SetupError "$(CannotSwap)" 1603
    ${EndIf}
    StrCpy $Existed 1
    ${If} $Relation == "fresh"
      # A writer may have added files while the destination was being checked.
      ${DirState} "$BackupDir" $1
      ${If} $1 != 0
        Call NuvoraRestoreProgram
        RMDir /r "$Stage"
        !insertmacro SetupError "$(UnregisteredFolder)" 1603
      ${EndIf}
    ${EndIf}
  ${EndIf}
  !insertmacro MoveProgramFolder "$Stage" "$INSTDIR"
  ${If} ${Errors}
    Call NuvoraRestoreProgram
    RMDir /r "$Stage"
    !insertmacro SetupError "$(CannotSwap)" 1603
  ${EndIf}

  ${If} $Action == "clean"
    !insertmacro RunData "$INSTDIR" "reset" "$INSTDIR"
    ${If} $ToolExit == 2
      !insertmacro SetupMessage ${SETUP_WARNING} "$(Leftovers)"
    ${ElseIf} $ToolExit != 0
      !insertmacro MoveProgramFolder "$INSTDIR" "$Stage"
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
    ${If} $Relation == "fresh"
      # Never delete files added to a previously empty folder during setup.
      RMDir "$BackupDir"
    ${Else}
      RMDir /r "$BackupDir"
    ${EndIf}
  ${EndIf}
SectionEnd

Function NuvoraRestoreProgram
  ${If} $Existed == 1
    !insertmacro MoveProgramFolder "$BackupDir" "$INSTDIR"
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
    !insertmacro SetupMessage ${SETUP_ERASE} "$(EraseConfirm)"
    StrCmp $DialogResult ${SETUP_IDYES} confirmed
    Abort
confirmed:
    StrCpy $Action "uninstall-purge"
  ${EndIf}
FunctionEnd

Function un.onInit
  !insertmacro SetupEnglish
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
  !insertmacro SetupEnglish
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

  Call un.NuvoraCheckRunning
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
  !insertmacro MoveProgramFolder "$INSTDIR" "$BackupDir"
  ${If} ${Errors}
    !insertmacro SetupError "$(CannotSwap)" 1603
  ${EndIf}

  !insertmacro RunData "$BackupDir" "$Action" "$INSTDIR"
  ${If} $ToolExit != 0
  ${AndIf} $ToolExit != 2
    !insertmacro MoveProgramFolder "$BackupDir" "$INSTDIR"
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
    !insertmacro SetupMessage ${SETUP_WARNING} "$(Leftovers)"
  ${EndIf}
  !insertmacro RemoveLegacyLinks
  !insertmacro RemoveOwnedLink "$SMPROGRAMS\${PRODUCT}.lnk"
  !insertmacro RemoveOwnedLink "$DESKTOP\${SHORTCUT}.lnk"
  DeleteRegKey HKCU "${UNINSTALL_KEY}"
  DeleteRegKey HKCU "${INSTALL_KEY}"
SectionEnd
