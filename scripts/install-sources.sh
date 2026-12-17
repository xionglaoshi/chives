# Shared by the macOS developer checkout installers. Scope settings to child processes.
chives_from_mirrors() {
    local kind=$1 base delay=5 rc
    local -a mirrors
    shift
    case "$kind" in
        python) mirrors=(https://mirrors.aliyun.com/pypi/simple https://mirrors.cloud.tencent.com/pypi/simple https://pypi.tuna.tsinghua.edu.cn/simple) ;;
        npm) mirrors=(https://registry.npmmirror.com/ https://mirrors.cloud.tencent.com/npm/ https://mirrors.huaweicloud.com/repository/npm/) ;;
        browser) mirrors=(https://registry.npmmirror.com/-/binary/playwright https://cdn.npmmirror.com/binaries/playwright https://npmmirror.com/mirrors/playwright) ;;
        runtime) mirrors=(https://registry.npmmirror.com/-/binary/python-build-standalone https://cdn.npmmirror.com/binaries/python-build-standalone) ;;
        *) return 2 ;;
    esac
    local report
    report=$(mktemp)
    while true; do
        : > "$report"
        for base in "${mirrors[@]}"; do
            printf '    %s · %s\n' "$kind" "$base"
            if (
                case "$kind" in
                    python) unset UV_INDEX UV_INDEX_URL UV_EXTRA_INDEX_URL; export UV_DEFAULT_INDEX="$base" UV_HTTP_RETRIES=3 ;;
                    npm) export npm_config_registry="$base" npm_config_fetch_retries=2 npm_config_audit=false ;;
                    browser) unset PLAYWRIGHT_CHROMIUM_DOWNLOAD_HOST; export PLAYWRIGHT_DOWNLOAD_HOST="$base" ;;
                    runtime) export UV_PYTHON_INSTALL_MIRROR="$base" ;;
                esac
                "$@"
            ) 2>&1 | tee -a "$report"; then
                rm -- "$report"
                return 0
            else
                rc=$?
            fi
        done
        if ! grep -Eiq 'timeout|timed out|ECONNRESET|ENOTFOUND|temporary failure|network is unreachable|failed to download|socket hang up' "$report"; then
            rm -- "$report"
            return "$rc"
        fi
        printf '网络中断，%s 秒后重新轮换。按 Ctrl+C 取消。\n' "$delay"
        sleep "$delay"
        delay=$((delay < 30 ? delay * 2 : 60))
    done
}
