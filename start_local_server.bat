@echo off
chcp 65001 > nul
setlocal
set "BASE_DIR=%~dp0"
set "PORT=8765"

echo ========================================================
echo  JRA騎手 買い条件データ図鑑 ローカルサーバー起動
echo ========================================================
echo.
echo PCブラウザ: http://localhost:%PORT%/
echo.
echo 同じWi-FiのAndroidスマホから開く場合:
for /f "tokens=2 delims=:" %%a in ('ipconfig ^| findstr /C:"IPv4"') do (
    for /f "tokens=1" %%b in ("%%a") do echo   http://%%b:%PORT%/
)
echo.
echo 終了するにはこのウィンドウで Ctrl+C を押してください。
echo.
start "" "http://localhost:%PORT%/"
python -m http.server %PORT% --bind 0.0.0.0 --directory "%BASE_DIR%docs"
endlocal
