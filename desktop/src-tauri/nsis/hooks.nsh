; Sentra's installer runs while the previous version may still be open, and Windows will
; not let an installer replace a locked .exe. When that happened the old install survived
; and NSIS put this one beside it (C:\Program Files\Sentra1), leaving two copies of the
; same app on one machine. Stopping both processes before any file is written is what
; makes this an upgrade in place.
;
; taskkill on a process that is not running exits non-zero; that is expected and ignored.

!macro NSIS_HOOK_PREINSTALL
  DetailPrint "Stopping a running Sentra..."
  nsExec::Exec 'taskkill /F /IM "sentra-service.exe"'
  Pop $0
  nsExec::Exec 'taskkill /F /IM "Sentra.exe"'
  Pop $0
  Sleep 800
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  DetailPrint "Stopping Sentra..."
  nsExec::Exec 'taskkill /F /IM "sentra-service.exe"'
  Pop $0
  nsExec::Exec 'taskkill /F /IM "Sentra.exe"'
  Pop $0
  Sleep 500
!macroend
