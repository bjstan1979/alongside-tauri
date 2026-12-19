Unicode true
RequestExecutionLevel user
SetCompressor /SOLID lzma
Name "并肩 · 咨询师版 ${VERSION}"
OutFile "${OUTPUT}"
InstallDir "$LOCALAPPDATA\Programs\Alongside-Counselor"
Icon "../src-tauri/icons/icon.ico"
!define KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\Alongside-Counselor"
!include "MUI2.nsh"
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"
Section
  SetOutPath "$INSTDIR"
  File /oname=Alongside-Counselor.exe "${BINARY}"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortcut "$SMPROGRAMS\并肩 · 咨询师版.lnk" "$INSTDIR\Alongside-Counselor.exe"
  CreateShortcut "$DESKTOP\并肩 · 咨询师版.lnk" "$INSTDIR\Alongside-Counselor.exe"
  WriteRegStr HKCU "${KEY}" "DisplayName" "并肩 · 咨询师版"
  WriteRegStr HKCU "${KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${KEY}" "DisplayIcon" "$INSTDIR\Alongside-Counselor.exe"
  WriteRegStr HKCU "${KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
SectionEnd
Section "Uninstall"
  Delete "$SMPROGRAMS\并肩 · 咨询师版.lnk"
  Delete "$DESKTOP\并肩 · 咨询师版.lnk"
  Delete "$INSTDIR\Alongside-Counselor.exe"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  DeleteRegKey HKCU "${KEY}"
SectionEnd
