@echo off
chcp 65001 > nul
setlocal
set "BASE_DIR=%~dp0"

echo ========================================================
echo  JRA騎手 買い条件データ更新 ＆ GitHub Pages 自動反映
echo ========================================================
echo.

echo [1/3] C:\TFJV 最新データから全騎手JSONを再生成中...
python "%BASE_DIR%scripts\build_jockey_db.py"
if errorlevel 1 (
    echo [ERROR] データ生成に失敗しました。
    pause
    exit /b 1
)

echo.
echo [2/3] データ品質・公式数値チェック中...
python "%BASE_DIR%scripts\verify_data.py"
if errorlevel 1 (
    echo [ERROR] 検証に失敗しました。
    pause
    exit /b 1
)

echo.
echo [3/3] GitHub Pages へアップロード中...
cd /d "%BASE_DIR%"
git add docs/data
git diff --cached --quiet
if %errorlevel%==0 (
    echo 変更はありませんでした。
) else (
    git commit -m "chore: update jockey buy-guide stats (%date%)"
    git push origin main
    if errorlevel 1 (
        echo [ERROR] git push に失敗しました。認証状態を確認してください。
        pause
        exit /b 1
    )
    echo 完了！1〜2分後に Android 側のアプリを再読み込みすると最新データに更新されます。
)
pause
endlocal
