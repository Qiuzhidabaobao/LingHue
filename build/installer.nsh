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
