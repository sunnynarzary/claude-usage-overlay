' Silent launcher — starts the overlay with no console window.
Dim shell, appDir
Set shell = CreateObject("WScript.Shell")
appDir = Left(WScript.ScriptFullName, InStrRev(WScript.ScriptFullName, "\") - 1)
On Error Resume Next
shell.Environment("PROCESS").Remove("ELECTRON_RUN_AS_NODE")
On Error GoTo 0
shell.Run """" & appDir & "\node_modules\electron\dist\electron.exe"" """ & appDir & """", 0, False
