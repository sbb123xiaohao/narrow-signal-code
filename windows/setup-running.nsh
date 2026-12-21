Var RunningTries

!macro DefineRunningCheck prefix
Function ${prefix}NuvoraCheckRunning
check_again:
  # Give closing Electron helpers and short scheduled tasks a moment to exit.
  StrCpy $RunningTries 0
  ${Do}
    NarrowSetup::Running /NOUNLOAD "$INSTDIR\${APP_EXE}"
    Pop $RunningPID
    ${If} $RunningPID == 0
      Return
    ${EndIf}
    ${If} $RunningTries >= 8
      ${ExitDo}
    ${EndIf}
    Sleep 250
    IntOp $RunningTries $RunningTries + 1
  ${Loop}
  ${If} $RunningPID == -1
    !insertmacro SetupMessage ${SETUP_RETRY} "$(ProcessUnknown)"
    StrCmp $DialogResult ${SETUP_IDRETRY} check_again
    SetErrorLevel 1603
  ${ElseIf} $RunningPID == -2
    !insertmacro SetupMessage ${SETUP_RETRY} "$(ProgramLocked)"
    StrCmp $DialogResult ${SETUP_IDRETRY} check_again
    SetErrorLevel 1603
  ${Else}
    !insertmacro SetupMessage ${SETUP_RETRY} "$(CloseApplication)"
    StrCmp $DialogResult ${SETUP_IDRETRY} check_again
    SetErrorLevel 1602
  ${EndIf}
  ${If} $Stage != ""
    SetOutPath "$TEMP"
    RMDir /r "$Stage"
  ${EndIf}
  Quit
FunctionEnd
!macroend
