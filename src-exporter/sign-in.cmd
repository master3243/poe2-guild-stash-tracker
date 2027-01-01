@echo off
setlocal
cd /d "%~dp0.."
set "stash_gh=gh"
if exist "exported\.github-tools\gh.exe" set "stash_gh=%CD%\exported\.github-tools\gh.exe"
"%stash_gh%" auth status --hostname github.com >nul 2>&1
if errorlevel 1 "%stash_gh%" auth login --hostname github.com --git-protocol ssh --skip-ssh-key --web
if errorlevel 1 goto finish
"%stash_gh%" api --method POST repos/master3243/poe2-guild-stash-tracker/pages -f build_type=workflow --silent
if errorlevel 1 "%stash_gh%" api --method PUT repos/master3243/poe2-guild-stash-tracker/pages -f build_type=workflow --silent
if errorlevel 1 goto finish
where py >nul 2>&1
if errorlevel 1 (
    python -B "%~dp0sync_guild_stash.py" --publish-only
) else (
    py -3 -B "%~dp0sync_guild_stash.py" --publish-only
)
:finish
set "stash_result=%errorlevel%"
echo.
pause
exit /b %stash_result%
