@echo off
setlocal
cd /d "%~dp0"
where.exe node.exe >nul 2>nul
if errorlevel 1 (
  for /f "usebackq delims=" %%N in (`powershell.exe -NoProfile -Command "(Get-AppxPackage -Name 'OpenAI.CodexPrimaryRuntime*' | Sort-Object Version -Descending | Select-Object -First 1).InstallLocation"`) do set "PATH=%%N\dependencies\node\bin;%PATH%"
)
node.exe -e "process.exit(Number(process.versions.node.split('.')[0])>=20?0:1)" >nul 2>nul
if errorlevel 1 (
  echo Please install Node.js 20 or newer, then try again.
  goto failed
)
if exist "apps\server\dist\index.mjs" (
  node.exe scripts/start-local.mjs %*
  if errorlevel 1 goto failed
  exit /b 0
)
if not exist "node_modules\tsx\package.json" (
  if exist "node_modules\" (
    echo The local dependencies are incomplete. Run npm install in this folder.
    goto failed
  )
  where.exe npm.cmd >nul 2>nul
  if errorlevel 1 (
    echo Source checkout requires npm. Install Node.js with npm or use the offline build.
    goto failed
  )
  call npm.cmd ci
  if errorlevel 1 goto failed
)
if not exist "apps\web\dist\index.html" (
  node.exe node_modules\vite\bin\vite.js build apps\web
  if errorlevel 1 goto failed
)
node.exe --import tsx scripts/start-local.mjs %*
if errorlevel 1 goto failed
exit /b 0

:failed
if /i not "%~1"=="--no-browser" pause
exit /b 1
