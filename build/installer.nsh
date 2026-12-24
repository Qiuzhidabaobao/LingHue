!ifndef BUILD_UNINSTALLER
  ; Keep electron-builder's normal close/wait logic, then protect the profile
  ; BEFORE uninstallOldVersion. customInstall runs too late for existing users.
  !include "getProcessInfo.nsh"
  Var pid
  !macro preInit
    ; A legacy updater can be running from the very tree it needs to remove.
    ; Wait for that installer to release its single-instance mutex.
    ${StdUtils.TestParameter} $0 "profile-relocated"
    ${If} $0 == "true"
      Sleep 1500
    ${EndIf}
  !macroend

  !macro customCheckAppRunning
    !insertmacro IS_POWERSHELL_AVAILABLE
    StrCpy $0 $EXEDIR 8 -8
    ${If} $0 == "\updates"
      ; Match LingHue.exe by name, not every process below the install path.
      StrCpy $IsPowerShellAvailable 1
    ${EndIf}
    !insertmacro _CHECK_APP_RUNNING
    Call ProtectLingHueProfile
  !macroend

  !macro customHeader
    Function ProtectLingHueProfile
      InitPluginsDir
      File /oname=$PLUGINSDIR\protect-profile.ps1 "${BUILD_RESOURCES_DIR}\protect-profile.ps1"
      ReadRegStr $0 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" InstallLocation
      ReadRegStr $1 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
      SetShellVarContext current
      StrCpy $2 "$APPDATA\LingHue"
      ${If} $installMode == "all"
        SetShellVarContext all
      ${EndIf}
      nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File "$PLUGINSDIR\protect-profile.ps1" -Profile "$2" -Install "$INSTDIR" -OldInstall "$0" -OldUserInstall "$1" -Installer "$EXEPATH"'
      Pop $3
      ${If} $3 == 0
      ${AndIf} ${FileExists} "$PLUGINSDIR\relocated.ini"
        ReadINIStr $4 "$PLUGINSDIR\relocated.ini" "update" "path"
        StrCpy $5 ""
        ${If} ${isForceRun}
        ${OrIfNot} ${Silent}
          StrCpy $5 "--force-run"
        ${EndIf}
        ClearErrors
        Exec '"$4" /S --updated --profile-relocated $5 /D=$INSTDIR'
        ${IfNot} ${Errors}
          Quit
        ${EndIf}
        StrCpy $3 1
      ${EndIf}
      ${If} $3 != 0
        MessageBox MB_OK|MB_ICONSTOP "无法安全迁移灵织绘梦的数据，已停止安装。请关闭软件、检查磁盘空间和文件权限后重试。" /SD IDOK
        SetErrorLevel 2
        Quit
      ${EndIf}
      ClearErrors
    FunctionEnd

    ; The elevated inner installer skips CHECK_APP_RUNNING.
    Section -ProtectElevatedProfile
      ${If} ${UAC_IsInnerInstance}
        Call ProtectLingHueProfile
      ${EndIf}
    SectionEnd
  !macroend
!endif

!macro customInstall
  ; Compress only shipped runtime files. On unsupported volumes installation still succeeds.
  Push $0
  Push $OUTDIR
  SetOutPath "$INSTDIR"
  nsExec::Exec '"$SYSDIR\compact.exe" /C /I /Q /EXE:XPRESS8K "${APP_EXECUTABLE_FILENAME}" "dxcompiler.dll" "resources.pak" "icudtl.dat" "vk_swiftshader.dll" "d3dcompiler_47.dll" "ffmpeg.dll" "LICENSES.chromium.html"'
  Pop $0
  Pop $0
  SetOutPath "$0"
  Pop $0
!macroend
