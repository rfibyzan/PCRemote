@echo off
rem dashshot.bat: developer tool, not part of build.bat or CI. Builds
rem DashShot.exe (DashShot.cs + the native dashboard sources) and renders the
rem launcher\dashshot\*.json samples to PNGs in %TEMP%\dashshot, to compare
rem with docs\mockups\redesign-shadcn.png. Extra arguments go to DashShot.exe
rem (e.g. "dashshot.bat --tall" for full-page pictures, "--en" for English).
setlocal
cd /d "%~dp0"
set "CSC=%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if not exist "%CSC%" set "CSC=%WINDIR%\Microsoft.NET\Framework\v4.0.30319\csc.exe"
if not exist "%CSC%" (echo csc.exe not found. & exit /b 1)
set "OUT=%TEMP%\dashshot"
if exist "%OUT%\*.png" del /q "%OUT%\*.png"

"%CSC%" /nologo /noconfig /target:exe /r:System.dll /r:System.Core.dll /r:System.Drawing.dll /r:System.Windows.Forms.dll /r:Accessibility.dll /r:System.Web.Extensions.dll /out:DashShot.exe DashShot.cs NativeDash.cs DashControls.cs DashMotion.cs DashTheme.cs DashClient.cs DashData.cs DashLang.cs || goto fail
DashShot.exe "%OUT%" dashshot %*
set "RC=%ERRORLEVEL%"
del DashShot.exe
if not "%RC%"=="0" goto fail
echo PNGs in %OUT%
exit /b 0
:fail
echo dashshot failed.
exit /b 1
