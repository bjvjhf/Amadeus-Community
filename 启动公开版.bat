@echo off
setlocal EnableExtensions DisableDelayedExpansion
chcp 65001 >nul
cd /d "%~dp0" || exit /b 1
set "ELECTRON_RUN_AS_NODE="
set "ELECTRON_OVERRIDE_DIST_PATH="
set "ELECTRON_EXTRA_LAUNCH_ARGS="
set "NODE_OPTIONS="
set "NODE_PATH="
set "APP=node_modules\electron\dist\electron.exe"
for %%F in (package.json package-lock.json main\main.js renderer\index.html scripts\doctor.cjs) do if not exist "%%F" goto incomplete
if exist "%APP%" if exist node_modules\electron\dist\version if exist node_modules\electron\path.txt goto launch

echo Amadeus Community  首次启动
where.exe node.exe >nul 2>&1 || goto neednode
where.exe npm.cmd >nul 2>&1 || goto neednode
node.exe -e "const [m,n]=process.versions.node.split('.').map(Number);process.exit(process.arch==='x64' && (m>22 || m===22 && n>=12) ? 0 : 1)"
if errorlevel 1 goto neednode
if exist node_modules if not exist node_modules\electron\install.js goto partial
echo 要联网安装项目依赖和 Electron 吗？安装位置为本目录下的 node_modules。
echo 按 Y 安装并启动，按 N 退出。这里不需要输入 API Key。
choice /C YN /N /M "[Y/N] "
if errorlevel 255 goto failure
if errorlevel 2 exit /b 0
if not errorlevel 1 exit /b 1
if exist node_modules\electron\install.js goto electron
if exist node_modules goto partial
echo [1/3] 正在按锁文件安装依赖...
call npm.cmd ci --include=dev --ignore-scripts --no-audit --no-fund
if errorlevel 1 goto failure
:electron
echo [2/3] 正在下载或解压 Electron，请稍候...
node.exe node_modules\electron\install.js
if errorlevel 1 goto failure
echo [3/3] 正在检查运行环境、角色卡和场景...
node.exe scripts\doctor.cjs
if errorlevel 1 goto failure
:launch
if /i "%~1"=="--check" goto check
start "" "%~dp0%APP%" .
if errorlevel 1 goto failure
exit /b 0

:check
call npm.cmd run doctor
if errorlevel 1 exit /b 1
call npm.cmd test
exit /b %errorlevel%

:neednode
echo 请从 https://nodejs.org/ 安装 Windows x64 版 Node.js 24，保留 npm 选项后重新双击。
goto stop
:incomplete
echo 缺少项目文件。请完整解压源码后，再双击与 package.json 在一起的启动脚本。
goto stop
:partial
echo 已保留不完整的 node_modules。请将源码重新解压到新的空目录再试。
goto stop
:failure
echo 操作失败。若 Electron 下载中断可重新双击重试。其他情况请查看上面的提示和 docs\CONFIG.md。
:stop
pause
exit /b 1
