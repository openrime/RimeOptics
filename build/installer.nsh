; Custom NSIS hooks for RimeOptics in-app upgrades:
; 1. Always relaunch the exact executable inside $INSTDIR after a silent update.
; 2. Preserve the user-prepared private Python 3.12 runtime and optical catalog ($INSTDIR\runtime)
;    across in-app updates, while removing everything on an explicit full uninstallation.

!macro customInstall
  StrCpy $launchLink "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
!macroend

!macro customRemoveFiles
  ${if} ${isUpdated}
    Push $R0
    Push $R1
    SetOutPath $TEMP
    FindFirst $R0 $R1 "$INSTDIR\*.*"
    rimeoptics_clean_loop:
      StrCmp $R1 "" rimeoptics_clean_done
      StrCmp $R1 "." rimeoptics_clean_next
      StrCmp $R1 ".." rimeoptics_clean_next
      StrCmp $R1 "runtime" rimeoptics_clean_next
      StrCmp $R1 "${UNINSTALL_FILENAME}" rimeoptics_clean_next
      IfFileExists "$INSTDIR\$R1\*.*" 0 rimeoptics_clean_file
        RMDir /r "$INSTDIR\$R1"
        Goto rimeoptics_clean_next
      rimeoptics_clean_file:
        Delete "$INSTDIR\$R1"
      rimeoptics_clean_next:
        FindNext $R0 $R1
        Goto rimeoptics_clean_loop
    rimeoptics_clean_done:
    FindClose $R0
    Pop $R1
    Pop $R0
  ${else}
    SetOutPath $TEMP
    RMDir /r $INSTDIR
  ${endif}
!macroend
