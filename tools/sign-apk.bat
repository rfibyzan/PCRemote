@echo off
rem Tanda tangani APK hasil build lokal dengan kunci rilis, supaya bisa dipasang
rem menimpa aplikasi dari GitHub Releases. Kata sandi diketik di jendela ini dan
rem tidak disimpan. Pakai: sign-apk.bat [masuk.apk] [keluar.apk] [kunci.jks]
setlocal
set "ROOT=%~dp0.."
set "IN=%~1"
set "OUT=%~2"
set "KS=%~3"
if "%IN%"=="" set "IN=%ROOT%\mobile\android\app\build\outputs\apk\release\app-release.apk"
if "%OUT%"=="" set "OUT=%ROOT%\PCRemote-signed.apk"
if "%KS%"=="" for %%k in ("%ROOT%\mobile\*.jks") do set "KS=%%~fk"
if "%ANDROID_HOME%"=="" set "ANDROID_HOME=D:\Android\Sdk"
set "SIGNER="
for /d %%d in ("%ANDROID_HOME%\build-tools\*") do set "SIGNER=%%~fd\lib\apksigner.jar"

if not exist "%IN%" echo APK belum ada: "%IN%"& goto fail
if not exist "%KS%" echo Berkas kunci .jks tidak ada di folder mobile.& goto fail
if not exist "%SIGNER%" echo apksigner tidak ada di "%ANDROID_HOME%\build-tools".& goto fail

echo Ketik kata sandi keystore, lalu Enter. Hurufnya memang tidak terlihat.
echo Kalau kata sandi kuncinya berbeda, akan ditanyakan juga.
java -jar "%SIGNER%" sign --ks "%KS%" --out "%OUT%" "%IN%"
if errorlevel 1 echo Gagal menandatangani. Periksa kata sandinya, lalu coba lagi.& goto fail
java -jar "%SIGNER%" verify --print-certs "%OUT%"
if errorlevel 1 echo Tanda tangan tidak lolos pemeriksaan.& goto fail
echo.
echo Selesai: "%OUT%"
if "%SIGN_NOPAUSE%"=="" pause
exit /b 0

:fail
if "%SIGN_NOPAUSE%"=="" pause
exit /b 1
