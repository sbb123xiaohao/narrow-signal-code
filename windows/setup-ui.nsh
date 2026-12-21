# The installer runs before the workspace and its extensions exist. Only the
# bundled renderer draws controls. NSIS owns every action and its validation.
Var SetupPage
Var SetupDetail
Var InstallButton
Var WizardPath
Var DesktopOption
Var StartMenuOption
Var LaunchOption

LangString NewTitle ${LANG_ENGLISH} "Install Narrow Signal"
LangString UpdateTitle ${LANG_ENGLISH} "Update Narrow Signal"
LangString RepairTitle ${LANG_ENGLISH} "Repair Narrow Signal"
LangString FreshAction ${LANG_ENGLISH} "Install now"
LangString UpgradeAction ${LANG_ENGLISH} "Update now"
LangString RepairAction ${LANG_ENGLISH} "Repair now"
LangString ResetAction ${LANG_ENGLISH} "Reset and install"
LangString FreshHint ${LANG_ENGLISH} "Version ${APP_VERSION}"
LangString UpgradeHint ${LANG_ENGLISH} "Update from $InstalledVersion and keep your conversations"
LangString RepairHint ${LANG_ENGLISH} "Repair the app and keep your conversations and settings"
LangString ResetHint ${LANG_ENGLISH} "Deletes chats, settings, keys and the default workspace"
LangString ShortcutsDesktop ${LANG_ENGLISH} "Desktop shortcut"
LangString ShortcutsStart ${LANG_ENGLISH} "Add to Start menu"
LangString ClearLocal ${LANG_ENGLISH} "Clear local data"
LangString InstallOptions ${LANG_ENGLISH} "Install options"
LangString LicenseLink ${LANG_ENGLISH} "View license"
LangString DefaultFolder ${LANG_ENGLISH} "Use default"
LangString SetupBusyCopy ${LANG_ENGLISH} "Installing Narrow Signal"
LangString SetupBusyUpdate ${LANG_ENGLISH} "Updating Narrow Signal"
LangString SetupBusyRepair ${LANG_ENGLISH} "Repairing Narrow Signal"
LangString SetupComplete ${LANG_ENGLISH} "Narrow Signal is ready"
LangString SetupCompleteDetail ${LANG_ENGLISH} "You can now open your workspace"
LangString LaunchApp ${LANG_ENGLISH} "Open Narrow Signal now"
LangString FinishAction ${LANG_ENGLISH} "Finish"
LangString PageError ${LANG_ENGLISH} "Setup could not open this window. Reopen the installer and try again."

!macro ShowPanel page name label
  NarrowSetup::Page /NOUNLOAD ${page} "${name}" "v${APP_VERSION}" "${label}"
  Pop $0
  ${If} $0 != 1
    !insertmacro SetupError "$(PageError)" 1603
  ${EndIf}
!macroend

!macro BeginPanel name
  nsDialogs::Create 1018
  Pop $SetupPage
  ${If} $SetupPage == error
    !insertmacro SetupError "$(PageError)" 1603
  ${EndIf}
  !insertmacro ShowPanel $SetupPage "${name}" ""
  GetDlgItem $InstallButton $HWNDPARENT 1
!macroend

!macro PanelControl type handle role text
  ${NSD_Create${type}} 0 0 1 1 "${text}"
  Pop ${handle}
  ${If} ${handle} == error
    !insertmacro SetupError "$(PageError)" 1603
  ${EndIf}
  NarrowSetup::Place /NOUNLOAD ${handle} "${role}"
!macroend

Function NuvoraSetupPage
  !insertmacro BeginPanel "start"
  StrCpy $1 "$(NewTitle)"
  ${If} $Relation == "upgrade"
    StrCpy $1 "$(UpdateTitle)"
  ${ElseIf} $Relation == "same"
    StrCpy $1 "$(RepairTitle)"
  ${EndIf}
  !insertmacro PanelControl Label $0 title "$1"
  !insertmacro PanelControl Label $SetupDetail detail ""
  !insertmacro PanelControl Button $0 license "$(LicenseLink)"
  ${NSD_OnClick} $0 NuvoraLicense
  !insertmacro PanelControl Button $0 options "$(InstallOptions)"
  ${NSD_OnClick} $0 NuvoraOptions
  !insertmacro PanelControl Label $0 location "$(InstallLocation)"
  ${If} $Relation == "fresh"
    !insertmacro PanelControl DirRequest $WizardPath path "$INSTDIR"
    !insertmacro PanelControl Button $0 browse "$(ChooseFolder)"
    ${NSD_OnClick} $0 NuvoraBrowse
    !insertmacro PanelControl Button $0 default "$(DefaultFolder)"
    ${NSD_OnClick} $0 NuvoraUseDefault
  ${Else}
    !insertmacro PanelControl DirRequest $WizardPath fixed "$INSTDIR"
    SendMessage $WizardPath ${EM_SETREADONLY} 1 0
  ${EndIf}
  !insertmacro PanelControl Checkbox $DesktopOption desktop "$(ShortcutsDesktop)"
  ${NSD_SetState} $DesktopOption $DesktopShortcut
  !insertmacro PanelControl Checkbox $StartMenuOption start "$(ShortcutsStart)"
  ${NSD_SetState} $StartMenuOption $StartMenuShortcut
  ${If} $Relation != "fresh"
    !insertmacro PanelControl Checkbox $CleanOption clean "$(ClearLocal)"
    ${NSD_OnClick} $CleanOption NuvoraResetChanged
  ${EndIf}
  Call NuvoraUpdateAction
  nsDialogs::Show
FunctionEnd

Function NuvoraOptions
  Pop $0
  NarrowSetup::Toggle /NOUNLOAD
FunctionEnd

Function NuvoraLicense
  Pop $0
  File /oname=$PLUGINSDIR\narrow-signal-license.txt "..\LICENSE"
  ExecShell "open" "$PLUGINSDIR\narrow-signal-license.txt"
FunctionEnd

Function NuvoraResetChanged
  Pop $0
  Call NuvoraUpdateAction
FunctionEnd

Function NuvoraUpdateAction
  ${If} $Relation == "fresh"
    ${NSD_SetText} $InstallButton "$(FreshAction)"
    ${NSD_SetText} $SetupDetail "$(FreshHint)"
    Return
  ${EndIf}
  ${NSD_GetState} $CleanOption $0
  ${If} $0 == ${BST_CHECKED}
    ${NSD_SetText} $InstallButton "$(ResetAction)"
    ${NSD_SetText} $SetupDetail "$(ResetHint)"
  ${ElseIf} $Relation == "upgrade"
    ${NSD_SetText} $InstallButton "$(UpgradeAction)"
    ${NSD_SetText} $SetupDetail "$(UpgradeHint)"
  ${Else}
    ${NSD_SetText} $InstallButton "$(RepairAction)"
    ${NSD_SetText} $SetupDetail "$(RepairHint)"
  ${EndIf}
FunctionEnd

Function NuvoraSetupLeave
  ${If} $Relation == "fresh"
    Call NuvoraDirectoryLeave
  ${Else}
    Call NuvoraModeLeave
  ${EndIf}
  ${NSD_GetState} $DesktopOption $DesktopShortcut
  ${NSD_GetState} $StartMenuOption $StartMenuShortcut
FunctionEnd

Function NuvoraProgressPage
  StrCpy $0 "$(SetupBusyCopy)"
  ${If} $Action == "keep"
    ${If} $Relation == "upgrade"
      StrCpy $0 "$(SetupBusyUpdate)"
    ${ElseIf} $Relation == "same"
      StrCpy $0 "$(SetupBusyRepair)"
    ${EndIf}
  ${EndIf}
  !insertmacro ShowPanel $mui.InstFilesPage "progress" "$0"
FunctionEnd

Function NuvoraFinishPage
  !insertmacro BeginPanel "finish"
  !insertmacro PanelControl Label $0 title "$(SetupComplete)"
  !insertmacro PanelControl Label $0 detail "$(SetupCompleteDetail)"
  !insertmacro PanelControl Checkbox $LaunchOption launch "$(LaunchApp)"
  ${NSD_SetText} $InstallButton "$(FinishAction)"
  nsDialogs::Show
FunctionEnd

Function NuvoraFinishLeave
  ${NSD_GetState} $LaunchOption $0
  ${If} $0 == ${BST_CHECKED}
    ExecShell "open" "$INSTDIR\${APP_EXE}"
  ${EndIf}
FunctionEnd
