@echo off
chcp 65001 >nul
cd /d "%~dp0"

echo ============================================================
echo  把 agent-regress 发布到 GitHub
echo ============================================================
echo.
echo 第 1 步：先在浏览器打开下面这个地址，建一个【空仓库】
echo   https://github.com/new?name=agent-regress
echo   - Repository name 填：agent-regress
echo   - 不要勾 Add README / .gitignore / license
echo   - 点 Create repository
echo.
start "" "https://github.com/new?name=agent-regress"
pause
echo.

echo 第 2 步：检查远程地址
git remote get-url origin >nul 2>&1
if errorlevel 1 (
    git remote add origin https://github.com/Zion260/agent-regress.git
    echo   已设置 origin -^> https://github.com/Zion260/agent-regress.git
) else (
    echo   origin 已存在，跳过
)
echo.

echo 第 3 步：推送（会要求输入用户名和密码）
echo   用户名：Zion260
echo   密码  ：粘贴你的 GitHub Personal Access Token（输入时不显示）
echo.
echo   如果提示代理连不上，说明你的代理软件没开；本脚本不强制走代理。
echo.
set GIT_TERMINAL_PROMPT=1
set GCM_INTERACTIVE=Never
git -c credential.helper= push -u origin main
if errorlevel 1 (
    echo.
    echo [失败] 推送没成功。常见原因：
    echo   1^) Token 过期或权限不足（需要 repo 权限）
    echo   2^) 仓库不是空的（建仓时勾了 README）
    echo   3^) 网络/代理问题（先开代理软件再试）
    echo   4^) 报 schannel / AcquireCredentialsHandle 错误时，在本目录执行：
    echo        git config http.sslBackend openssl
    echo      然后重新运行本脚本。
    echo.
    pause
    exit /b 1
)

echo.
echo ============================================================
echo  推送成功。最后一步：开启 Pages
echo ============================================================
echo   即将打开 Settings - Pages 页面
echo   Build and deployment 的 Source 选择：GitHub Actions
echo   选完等 1-2 分钟，站点地址是：
echo   https://Zion260.github.io/agent-regress/
echo.
start "" "https://github.com/Zion260/agent-regress/settings/pages"
start "" "https://github.com/Zion260/agent-regress/actions"
echo.
pause
