; En silencio, NSIS se salta el archivo que no puede escribir y termina como si todo fuera bien.
AllowSkipFiles off

; Hasta la 1.10.1 el ejecutable se llamaba app.exe: hay que cerrar ese, no solo OptiHelx.exe.
!macro NSIS_HOOK_PREINSTALL
  ; Instalar a mano deja sin efecto una actualizacion a medias (src/update.rs), que siempre va en silencio.
  ${IfNot} ${Silent}
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\RunOnce" "OptiHelxUpdate"
    Delete "$APPDATA\optihelx\updates\running.txt"
    Delete "$APPDATA\optihelx\updates\result.txt"
  ${EndIf}
  ${If} ${FileExists} "$INSTDIR\app.exe"
    !insertmacro CheckIfAppIsRunning "app.exe" "${PRODUCTNAME}"
  ${EndIf}
!macroend

; Restos de una actualizacion que no se pudieron borrar entonces (src/update.rs).
!macro NSIS_HOOK_POSTUNINSTALL
  RMDir /r "$INSTDIR\_optihelx_previous"
  RMDir /r "$INSTDIR\_optihelx_failed"
  RMDir "$INSTDIR"
!macroend
