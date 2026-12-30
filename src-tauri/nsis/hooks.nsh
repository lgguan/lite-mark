; LiteMark NSIS installer hooks (minimal heuristics-safe pattern):
; 1. Detect & prompt to close running `lm.exe` or legacy `Programs\LiteMark` instances before install/uninstall.
; 2. Provision `lm.exe` CLI binary and Markdown / folder right-click entries; PATH & legacy cleanup run on first app start.

!macro NSIS_HOOK_PREINSTALL
  ${If} ${FileExists} "$INSTDIR\lm.exe"
    !insertmacro CheckIfAppIsRunning "$INSTDIR\lm.exe" "LiteMark (lm)"
  ${EndIf}

  ReadEnvStr $0 "LOCALAPPDATA"
  ${If} $0 != ""
  ${AndIf} "$INSTDIR" != "$0\Programs\LiteMark"
    ${If} ${FileExists} "$0\Programs\LiteMark\litemark.exe"
      !insertmacro CheckIfAppIsRunning "$0\Programs\LiteMark\litemark.exe" "LiteMark"
    ${EndIf}
    ${If} ${FileExists} "$0\Programs\LiteMark\lm.exe"
      !insertmacro CheckIfAppIsRunning "$0\Programs\LiteMark\lm.exe" "LiteMark (lm)"
    ${EndIf}
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTINSTALL
  CopyFiles /SILENT "$INSTDIR\${MAINBINARYNAME}.exe" "$INSTDIR\lm.exe"
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.md\shell\LiteMark" "" "使用 LiteMark 打开"
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.md\shell\LiteMark" "Icon" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\",0"
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.md\shell\LiteMark\command" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\""
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.markdown\shell\LiteMark" "" "使用 LiteMark 打开"
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.markdown\shell\LiteMark" "Icon" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\",0"
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.markdown\shell\LiteMark\command" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\""
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.mdown\shell\LiteMark" "" "使用 LiteMark 打开"
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.mdown\shell\LiteMark" "Icon" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\",0"
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\.mdown\shell\LiteMark\command" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\""
  WriteRegStr HKCU "Software\Classes\Directory\shell\LiteMark" "" "用 LiteMark 打开工作区"
  WriteRegStr HKCU "Software\Classes\Directory\shell\LiteMark" "Icon" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\",0"
  WriteRegStr HKCU "Software\Classes\Directory\shell\LiteMark\command" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\""
  WriteRegStr HKCU "Software\Classes\Directory\Background\shell\LiteMark" "" "用 LiteMark 打开工作区"
  WriteRegStr HKCU "Software\Classes\Directory\Background\shell\LiteMark" "Icon" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\",0"
  WriteRegStr HKCU "Software\Classes\Directory\Background\shell\LiteMark\command" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%V$\""
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ${If} ${FileExists} "$INSTDIR\lm.exe"
    !insertmacro CheckIfAppIsRunning "$INSTDIR\lm.exe" "LiteMark (lm)"
    Delete "$INSTDIR\lm.exe"
  ${EndIf}
  ${If} $UpdateMode <> 1
    ${If} ${FileExists} "$INSTDIR\${MAINBINARYNAME}.exe"
      ExecWait '"$INSTDIR\${MAINBINARYNAME}.exe" --uninstall-cli'
    ${EndIf}
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  DeleteRegKey HKCU "Software\Classes\SystemFileAssociations\.md\shell\LiteMark"
  DeleteRegKey HKCU "Software\Classes\SystemFileAssociations\.markdown\shell\LiteMark"
  DeleteRegKey HKCU "Software\Classes\SystemFileAssociations\.mdown\shell\LiteMark"
  DeleteRegKey HKCU "Software\Classes\Directory\shell\LiteMark"
  DeleteRegKey HKCU "Software\Classes\Directory\Background\shell\LiteMark"
!macroend
