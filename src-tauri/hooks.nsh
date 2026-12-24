; Hasta la 1.10.1 el ejecutable se llamaba app.exe: hay que cerrar ese, no solo OptiHelx.exe.
!macro NSIS_HOOK_PREINSTALL
  ${If} ${FileExists} "$INSTDIR\app.exe"
    !insertmacro CheckIfAppIsRunning "app.exe" "${PRODUCTNAME}"
  ${EndIf}
!macroend
