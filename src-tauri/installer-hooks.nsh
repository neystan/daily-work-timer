; Respect the selected F: drive for a first installation, while retaining upgrades and /D overrides.
!define MUI_CUSTOMFUNCTION_GUIINIT DailyTimerDefaultDirectory

Function DailyTimerDefaultDirectory
  Push $R0
  Push $R1
  ; Hooks are included before Tauri's product defines, so resolve the default folder at runtime.
  ${GetOptions} $CMDLINE "/D=" $R0
  IfErrors daily_timer_no_directory_override daily_timer_directory_done
daily_timer_no_directory_override:
  ClearErrors
  ${GetFileName} "$INSTDIR" $R1
  ReadRegStr $R0 SHCTX "Software\dailyworktimer\$R1" ""
  StrCmp $R0 "" 0 daily_timer_directory_done
  StrCmp $INSTDIR "$LOCALAPPDATA\$R1" 0 daily_timer_directory_done
  IfFileExists "F:\*.*" 0 daily_timer_directory_done
  StrCpy $INSTDIR "F:\Applications\DailyTimer"
daily_timer_directory_done:
  Pop $R1
  Pop $R0
FunctionEnd
