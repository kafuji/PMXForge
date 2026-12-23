; .pmx の「プログラムから開く」に加える。ダブルクリックで開くアプリ（既定）は変えない。
!macro customInstall
  WriteRegStr SHELL_CONTEXT "Software\Classes\${APP_ID}.pmx\shell\open\command" "" '"$appExe" "%1"'
  WriteRegNone SHELL_CONTEXT "Software\Classes\.pmx\OpenWithProgids" "${APP_ID}.pmx"
!macroend

; 更新のときも、古い版のアンインストーラーがここを通る。
!macro customUnInstall
  ${ifNot} ${isUpdated}
    DeleteRegKey SHELL_CONTEXT "Software\Classes\${APP_ID}.pmx"
    DeleteRegValue SHELL_CONTEXT "Software\Classes\.pmx\OpenWithProgids" "${APP_ID}.pmx"
    ; 次の更新で差分だけを取り込むために残してある、インストーラーの控え
    RMDir /r "$LOCALAPPDATA\${APP_PACKAGE_NAME}-updater"
  ${endIf}
!macroend
