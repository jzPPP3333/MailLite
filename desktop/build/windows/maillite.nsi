; MailLite Windows NSIS Installer Script (supports custom install dir, never forces C:\)
!include "MUI2.nsh"

!ifndef APP_NAME
  !define APP_NAME "MailLite"
!endif
!ifndef EXEC_NAME
  !define EXEC_NAME "MailLite.exe"
!endif
!ifndef APP_VERSION
  !define APP_VERSION "1.2.0"
!endif
!ifndef OUT_FILE
  !define OUT_FILE "MailLite-Setup.exe"
!endif
!ifndef SOURCE_EXE
  !define SOURCE_EXE "MailLite.exe"
!endif
!ifndef ICON_FILE
  !define ICON_FILE "..\icons\appicon.ico"
!endif

Name "${APP_NAME} ${APP_VERSION}"
OutFile "${OUT_FILE}"
Unicode True
InstallDir "$LOCALAPPDATA\Programs\${APP_NAME}"
InstallDirRegKey HKCU "Software\${APP_NAME}" "InstallDir"
RequestExecutionLevel user

!define MUI_ICON "${ICON_FILE}"
!define MUI_UNICON "${ICON_FILE}"
!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_RUN "$INSTDIR\${EXEC_NAME}"

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "SimpChinese"
!insertmacro MUI_LANGUAGE "English"

Section "Install"
  ; 覆盖安装前先关闭后台系统托盘驻留的旧版主进程，严禁使用 /T（避免旧版直接拉起安装程序时误杀安装程序自身）
  nsExec::ExecToLog 'taskkill /F /IM "${EXEC_NAME}"'
  Pop $0
  Sleep 600

  SetOutPath "$INSTDIR"
  ; Windows 内核在进程退出后可能短暂保持可执行映像映射：先尝试清理历史 .old 备份，
  ; 若目标 exe 仍被映射占用则依次改名到未占用槽位腾位再写入新二进制，杜绝覆盖写锁导致静默安装失败
  Delete "$INSTDIR\${EXEC_NAME}.old"
  Delete "$INSTDIR\${EXEC_NAME}.old.1"
  Delete "$INSTDIR\${EXEC_NAME}.old.2"
  IfFileExists "$INSTDIR\${EXEC_NAME}" 0 skip_rename_old
    ClearErrors
    Delete "$INSTDIR\${EXEC_NAME}"
    IfFileExists "$INSTDIR\${EXEC_NAME}" 0 skip_rename_old
    ClearErrors
    Rename "$INSTDIR\${EXEC_NAME}" "$INSTDIR\${EXEC_NAME}.old"
    IfErrors 0 mark_old_reboot
    ClearErrors
    Rename "$INSTDIR\${EXEC_NAME}" "$INSTDIR\${EXEC_NAME}.old.1"
    IfErrors 0 mark_old1_reboot
    ClearErrors
    Rename "$INSTDIR\${EXEC_NAME}" "$INSTDIR\${EXEC_NAME}.old.2"
    Delete /REBOOTOK "$INSTDIR\${EXEC_NAME}.old.2"
    Goto skip_rename_old
    mark_old1_reboot:
    Delete /REBOOTOK "$INSTDIR\${EXEC_NAME}.old.1"
    Goto skip_rename_old
    mark_old_reboot:
    Delete /REBOOTOK "$INSTDIR\${EXEC_NAME}.old"
  skip_rename_old:
  ClearErrors
  File "/oname=${EXEC_NAME}" "${SOURCE_EXE}"
  IfErrors 0 write_ok
    SetErrorLevel 2
    Abort
  write_ok:

  WriteRegStr HKCU "Software\${APP_NAME}" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_NAME}" "DisplayName" "${APP_NAME}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_NAME}" "DisplayVersion" "${APP_VERSION}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_NAME}" "DisplayIcon" "$INSTDIR\${EXEC_NAME}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_NAME}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteUninstaller "$INSTDIR\Uninstall.exe"

  CreateDirectory "$SMPROGRAMS\${APP_NAME}"
  CreateShortCut "$SMPROGRAMS\${APP_NAME}\${APP_NAME}.lnk" "$INSTDIR\${EXEC_NAME}"
  CreateShortCut "$DESKTOP\${APP_NAME}.lnk" "$INSTDIR\${EXEC_NAME}"
SectionEnd

Section "Uninstall"
  nsExec::ExecToLog 'taskkill /F /IM "${EXEC_NAME}"'
  Pop $0
  Sleep 400

  Delete "$DESKTOP\${APP_NAME}.lnk"
  Delete "$SMPROGRAMS\${APP_NAME}\${APP_NAME}.lnk"
  RMDir "$SMPROGRAMS\${APP_NAME}"
  Delete "$INSTDIR\${EXEC_NAME}"
  Delete "$INSTDIR\${EXEC_NAME}.old"
  Delete "$INSTDIR\${EXEC_NAME}.old.1"
  Delete "$INSTDIR\${EXEC_NAME}.old.2"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_NAME}"
  DeleteRegKey HKCU "Software\${APP_NAME}"
SectionEnd
