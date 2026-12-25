; ShiroHaru Commercial NSIS Installer Script
; Renders a pre-install System Permissions & Capabilities Consent screen

!ifndef BUILD_UNINSTALLER
  !include "nsDialogs.nsh"
  !include "LogicLib.nsh"
  Var PermDialog
  Var PermChkAdmin
  Var PermAllowAdmin
!endif

!macro customInit
  !ifndef BUILD_UNINSTALLER
    StrCpy $PermAllowAdmin "false"
  !endif
!macroend

!macro customPageAfterChangeDir
  Page custom ShiroPermissionsPageCreate ShiroPermissionsPageLeave

  Function ShiroPermissionsPageCreate
    IfSilent 0 +2
      Abort
    ${if} ${isUpdated}
      Abort
    ${endif}
    !insertmacro MUI_HEADER_TEXT "Izin Sistem & Kemampuan Aplikasi" "Tinjau izin akses workspace dan PowerShell untuk ShiroHaru Desktop."
    nsDialogs::Create 1018
    Pop $PermDialog
    ${If} $PermDialog == error
      Abort
    ${EndIf}

    ${NSD_CreateLabel} 0 0 100% 24u "ShiroHaru membutuhkan izin lokal berikut agar fitur AI Agent berjalan optimal di Windows Anda:"
    Pop $0

    ${NSD_CreateCheckBox} 4u 28u 100% 14u "Akses Baca & Tulis Project Lokal (@ Workspace Indexer & Editor Kode)"
    Pop $0
    ${NSD_SetState} $0 ${BST_CHECKED}
    EnableWindow $0 0

    ${NSD_CreateCheckBox} 4u 46u 100% 14u "Eksekusi Windows PowerShell Terintegrasi (Build, Tes & Diagnostik Project)"
    Pop $0
    ${NSD_SetState} $0 ${BST_CHECKED}
    EnableWindow $0 0

    ${NSD_CreateCheckBox} 4u 64u 100% 14u "Izinkan Koneksi Google Auth & API Provider Cloud yang Dikonfigurasi Pengguna"
    Pop $0
    ${NSD_SetState} $0 ${BST_CHECKED}
    EnableWindow $0 0

    ${NSD_CreateCheckBox} 4u 88u 100% 16u "Izinkan Pra-Otorisasi Administrator (UAC) PowerShell untuk perintah sistem (Opsional)"
    Pop $PermChkAdmin
    ${NSD_SetState} $PermChkAdmin ${BST_UNCHECKED}

    ${NSD_CreateLabel} 0 112u 100% 24u "Seluruh API Key dienkripsi secara lokal menggunakan Windows DPAPI. Anda dapat mengubah semua izin kapan saja di Pengaturan aplikasi."
    Pop $0

    nsDialogs::Show
  FunctionEnd

  Function ShiroPermissionsPageLeave
    ${NSD_GetState} $PermChkAdmin $0
    ${If} $0 == ${BST_CHECKED}
      StrCpy $PermAllowAdmin "true"
    ${Else}
      StrCpy $PermAllowAdmin "false"
    ${EndIf}
  FunctionEnd
!macroend

!macro customInstall
  !ifndef BUILD_UNINSTALLER
    SetShellVarContext current
    CreateDirectory "$APPDATA\ShiroHaru"
    FileOpen $9 "$APPDATA\ShiroHaru\installer_permissions.json" w
    FileWrite $9 '{"consent_accepted":true,"allow_admin":$PermAllowAdmin,"source":"installer"}'
    FileClose $9
    ${if} $installMode == "all"
      SetShellVarContext all
    ${endif}
  !endif
!macroend

!macro customUnInstall
  MessageBox MB_YESNO|MB_ICONQUESTION "Hapus juga seluruh data lokal ShiroHaru (sesi chat, cache, dan pengaturan) di %APPDATA%\ShiroHaru?" IDNO skip_remove_appdata
    SetShellVarContext current
    RMDir /r "$APPDATA\ShiroHaru"
  skip_remove_appdata:
!macroend
