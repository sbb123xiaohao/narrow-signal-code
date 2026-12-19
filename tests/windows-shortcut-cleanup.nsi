# Runs only against disposable files in NSIS's private temporary folder.
# No installation, desktop, Start menu, or registry changes.
Target amd64-unicode
Unicode true
Name "Test isolated shortcut cleanup"
OutFile "${OUT_EXE}"
RequestExecutionLevel user
SilentInstall silent
!include "LogicLib.nsh"
!define APP_EXE "Nuvora Code.exe"
!include "../windows/shortcuts.nsh"

Section
  InitPluginsDir
  StrCpy $INSTDIR "$PLUGINSDIR\目录 (1)\Narrow Signal"
  SetOutPath "$INSTDIR"
  CreateDirectory "$PLUGINSDIR\其他程序"
  CopyFiles /SILENT "$EXEPATH" "$INSTDIR\${APP_EXE}"
  CopyFiles /SILENT "$EXEPATH" "$PLUGINSDIR\其他程序\${APP_EXE}"
  IfFileExists "$INSTDIR\${APP_EXE}" +3
    SetErrorLevel 14
    Quit
  IfFileExists "$PLUGINSDIR\其他程序\${APP_EXE}" +3
    SetErrorLevel 14
    Quit

  # The shell expands short folder names on volumes that support them.
  GetFullPathName /SHORT $0 "$INSTDIR"
  ${If} $0 != ""
  ${AndIf} ${FileExists} "$0\${APP_EXE}"
    StrCpy $INSTDIR "$0"
  ${EndIf}
  !insertmacro RememberAppTarget
  CreateShortcut "$PLUGINSDIR\owned.lnk" "$INSTDIR\${APP_EXE}" "" "$INSTDIR\${APP_EXE}" 0
  CreateShortcut "$PLUGINSDIR\unrelated.lnk" "$PLUGINSDIR\其他程序\${APP_EXE}" "" "$INSTDIR\${APP_EXE}" 0
  CreateShortcut "$PLUGINSDIR\other.lnk" "$EXEPATH" "" "$INSTDIR\${APP_EXE}" 0
  IfFileExists "$PLUGINSDIR\owned.lnk" +3
    SetErrorLevel 15
    Quit
  # At cleanup time the original executable no longer exists.
  SetOutPath "$TEMP"
  Delete "$INSTDIR\${APP_EXE}"
  IfFileExists "$PLUGINSDIR\目录 (1)\Narrow Signal\${APP_EXE}" 0 +3
    SetErrorLevel 19
    Quit

  !insertmacro RemoveOwnedLink "$PLUGINSDIR\owned.lnk"
  !insertmacro RemoveOwnedLink "$PLUGINSDIR\unrelated.lnk"
  !insertmacro RemoveOwnedLink "$PLUGINSDIR\other.lnk"
  ${If} ${FileExists} "$PLUGINSDIR\owned.lnk"
    SetErrorLevel 16
  ${ElseIfNot} ${FileExists} "$PLUGINSDIR\unrelated.lnk"
    SetErrorLevel 17
  ${ElseIfNot} ${FileExists} "$PLUGINSDIR\other.lnk"
    SetErrorLevel 18
  ${Else}
    SetErrorLevel 0
  ${EndIf}
SectionEnd
