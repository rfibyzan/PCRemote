@echo off
rem Builds the PC agent and puts it where PCRemote.exe and start.bat look for it.
rem PC Remote may keep running: the old file is moved aside.
setlocal
cd /d "%~dp0"
where cargo >nul 2>&1 || (echo Rust is missing: https://rustup.rs & exit /b 1)
cargo build --release --locked || exit /b 1
set "TO=..\agent\pcremote-agent.exe"
if exist "..\agent\pcremote-agent.old.exe" del /q "..\agent\pcremote-agent.old.exe" >nul 2>&1
if exist "%TO%" move /y "%TO%" "..\agent\pcremote-agent.old.exe" >nul
copy /y "target\x86_64-pc-windows-msvc\release\pcremote-agent.exe" "%TO%" >nul || exit /b 1
echo Built %TO%
