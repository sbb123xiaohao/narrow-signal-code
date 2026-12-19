!include "Win\COM.nsh"
!include "Win\Propkey.nsh"

# Explorer can expand a short parent (e.g. USER~1) in the stored target.
# Capture the long name before the uninstall transaction moves the program.
Var LongAppTarget
!macro RememberAppTarget
  StrCpy $LongAppTarget "$INSTDIR\${APP_EXE}"
  System::Call 'kernel32::GetLongPathNameW(w "$INSTDIR\${APP_EXE}", w .r0, i ${NSIS_MAX_STRLEN}) i.r1'
  ${If} $1 > 0
  ${AndIf} $1 < ${NSIS_MAX_STRLEN}
    StrCpy $LongAppTarget "$0"
  ${EndIf}
!macroend

# Only migrate or remove shortcuts targeting this installation. Never resolve
# a link interactively or follow it to a different installation.
!macro RemoveOwnedLink link
  ${If} ${FileExists} "${link}"
    !insertmacro ComHlpr_CreateInProcInstance ${CLSID_ShellLink} ${IID_IShellLink} r0 ""
    ${If} $0 P<> 0
      ${IUnknown::QueryInterface} $0 '("${IID_IPersistFile}",.r1)'
      ${If} $1 P<> 0
        ${IPersistFile::Load} $1 '("${link}",0).r2'
        ${If} $2 = 0
          ${IShellLink::GetPath} $0 '(.r3,${NSIS_MAX_STRLEN},0,4).r2'
          # Some shells replace non-ANSI characters with '?'. Only for a lossy
          # path, read the stored target ID list. Never infer the target from
          # the shortcut name, working directory or icon.
          ${If} $2 = 0
          ${AndIf} $3 != "$INSTDIR\${APP_EXE}"
            System::Call 'shlwapi::StrChrW(w r3, i 63) p.r4'
            ${If} $4 P<> 0
              ${IShellLink::GetIDList} $0 '(.r4).r2'
              ${If} $2 = 0
              ${AndIf} $4 P<> 0
                System::Call 'shell32::SHGetPathFromIDListW(p r4, w .r3) i.r5'
                System::Call 'ole32::CoTaskMemFree(p r4)'
                ${If} $5 = 0
                  StrCpy $2 1
                ${EndIf}
              ${EndIf}
            ${EndIf}
          ${EndIf}
          ${If} $2 = 0
            ${If} $3 == "$INSTDIR\${APP_EXE}"
            ${OrIf} $3 == "$LongAppTarget"
              Delete "${link}"
              System::Call 'shell32::SHChangeNotify(i 4, i 5, w "${link}", p 0)'
            ${EndIf}
          ${EndIf}
        ${EndIf}
        ${IUnknown::Release} $1 ""
      ${EndIf}
      ${IUnknown::Release} $0 ""
    ${EndIf}
  ${EndIf}
!macroend

!macro RemoveLegacyLinks
  !insertmacro RemoveOwnedLink "$SMPROGRAMS\Nuvora Code.lnk"
  !insertmacro RemoveOwnedLink "$DESKTOP\Nuvora Code.lnk"
  !insertmacro RemoveOwnedLink "$SMPROGRAMS\Narrow Signal Code.lnk"
  !insertmacro RemoveOwnedLink "$SMPROGRAMS\Narrow Signal Reminders.lnk"
!macroend

# Electron will replace a Start link missing either property, losing its icon.
!macro InstallAppLink link
  !insertmacro RemoveOwnedLink "${link}"
  ${IfNot} ${FileExists} "${link}"
    # The Windows packager verifies the first EXE icon group against static/icon.ico.
    CreateShortcut "${link}" "$INSTDIR\${APP_EXE}" "" "$INSTDIR\${APP_EXE}" 0 SW_SHOWNORMAL "" "${PRODUCT}"
    System::Call 'shell32::SHGetPropertyStoreFromParsingName(w "${link}", p 0, i 2, g "${IID_IPropertyStore}", *p.r0)i.r1'
    ${If} $1 = 0
      System::Call '*${SYSSTRUCT_PROPERTYKEY}(${PKEY_AppUserModel_ID})p.r2'
      System::Call '*(&w128 "${APP_ID}")p.r4'
      System::Call '*${SYSSTRUCT_PROPVARIANT}(${VT_LPWSTR},,p r4)p.r3'
      ${IPropertyStore::SetValue} $0 '($2,$3).r1'
      System::Free $4
      ${If} $1 = 0
        System::Call '*$2${SYSSTRUCT_PROPERTYKEY}(${PKEY_AppUserModel_ToastActivatorCLSID})'
        System::Call '*(&g16 "${TOAST_CLSID}")p.r4'
        System::Call '*$3${SYSSTRUCT_PROPVARIANT}(${VT_CLSID},,p r4)'
        ${IPropertyStore::SetValue} $0 '($2,$3).r1'
        System::Free $4
        ${If} $1 = 0
          ${IPropertyStore::Commit} $0 '.r1'
        ${EndIf}
      ${EndIf}
      System::Free $2
      System::Free $3
      ${IUnknown::Release} $0 ""
    ${EndIf}
    # Announce the new link after both identity properties have been committed.
    System::Call 'shell32::SHChangeNotify(i 2, i 5, w "${link}", p 0)'
    System::Call 'shell32::SHChangeNotify(i 0x2000, i 5, w "${link}", p 0)'
  ${Else}
    StrCpy $1 1
  ${EndIf}
  ${If} $1 != 0
    DetailPrint "Could not set shortcut identity for ${link} ($1)"
  ${EndIf}
!macroend
