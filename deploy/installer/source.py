"""Install a GitHub source snapshot using the upstream projects' distributions."""
from __future__ import annotations

from contextlib import contextmanager, nullcontext
import hashlib
import json
import os
from pathlib import Path
import re
import select
import shutil
import subprocess
import sys
import tarfile
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import unquote, urlsplit
import zipfile

# The entrance runs with -I: import only the helper from the very same archive.
sys.path.insert(0, str(Path(__file__).resolve().parent))
import install as core

NPM_REGISTRY = "https://registry.npmmirror.com"
NPM_SOURCES = (NPM_REGISTRY, "https://mirrors.cloud.tencent.com/npm",
               "https://mirrors.huaweicloud.com/repository/npm")
NODE_SOURCES = (NPM_REGISTRY + "/-/binary/node", "https://mirrors.cloud.tencent.com/nodejs-release",
                "https://mirrors.huaweicloud.com/nodejs")
PYTHON_SOURCES = ("https://mirrors.aliyun.com/pypi", "https://mirrors.cloud.tencent.com/pypi",
                  "https://pypi.tuna.tsinghua.edu.cn")
PYPI = PYTHON_SOURCES[0] + "/simple"
BROWSERS = (NPM_REGISTRY + "/-/binary/playwright", "https://cdn.npmmirror.com/binaries/playwright",
            "https://npmmirror.com/mirrors/playwright")
NPM_SHA256 = "9f58bff01604cb1b14008fef14dceb14d836a49225e45c6c2e37de3be3e707f0"  # npm 11.19.1
NODE_HASHES = {  # nodejs.org/dist/v26.9.0/SHASUMS256.txt
    "macos-arm64": "6f3de7ed853ee283b4bf24b6e426618f1d357401ce5815db1866eb85eb4b05d9",
    "macos-x64": "06b2e742ed9025dc84adc830243b3f731956eac9c321bccd0ede384209af02a8",
    "linux-arm64": "686d07ed3bc5d68d9f7bd4939b7e8849a87d0664ac19c8c5474474f44cc956db",
    "linux-x64": "c6ecd8efc1c1d395265891675319da7a7b3785c6be174bd78933cf4f057624d1",
    "windows-x64": "c8af870b5b3e9789a6cbdb30270e7c212e12d76a7afa7fc7f21b6b21cc22a71b",
}


# Playwright 1.65.2. Serve only verified browser archives, never the user's directory.
BROWSER_HASHES = {
    "chrome-headless-shell-linux-arm64.zip": "e1262e9f4f244c441dcb54aa0e9abe4cf7b266ab02dc666fd975bd55aba9b3dc",
    "chrome-headless-shell-linux64.zip": "77a6442fd3c8acd3bef9e1067fc26f5ef464277d22f0e8cb58dc3e4077a3e458",
    "chrome-headless-shell-mac-arm64.zip": "b08e7beaf02a19e2ee5ed6955f9c3853ab9176cd5bb57ba87afbb82e9f81cc29",
    "chrome-headless-shell-mac-x64.zip": "89c56fb080ab4e9ba76656d5669af2b2dfc313c11434871e8f4e351c08a5ffca",
    "chrome-headless-shell-win64.zip": "5db6a6948e6d1299ea3bc87c420d467bf343feae186a316921c930ce02056af5",
    "chrome-linux-arm64.zip": "4a9ea5f9422e268fff9df19908365b6d1e92da154607d0f90c7138cf6c42ce38",
    "chrome-linux64.zip": "370601106c1b5619aae5f06f7a3fdc60836486135934779461e2a208d777f596",
    "chrome-mac-arm64.zip": "43609676a41e29d1c7667935eb914a422eca98b2e49dcbfd6f3e9794202de12a",
    "chrome-mac-x64.zip": "6864109aa423785d5d5d52fd06bc1138e02b002fcd400955a2011358c5a8321f",
    "chrome-win64.zip": "3e2514fddb71f6727e2079369e03a6a4e105adcb28f05a6bfd875b782bddc431",
    "ffmpeg-linux-arm64.zip": "457360e803a7d8d5f8f7f5ecf562b2d338f6b4f7f86339d0c31938a451e8878b",
    "ffmpeg-linux.zip": "ee986434d158f74fb5d9c5ff1092026ceedb63f324fe90b5be89460926b7b679",
    "ffmpeg-mac-arm64.zip": "63e48ce8d4a6d9d496383e5ac557b26466e719fa29126bbbd5f5f7016ac9229c",
    "ffmpeg-mac.zip": "ffdf08ab13def2b63e81ed9782e39debc5bd498220e8e134f9a36e984db6d9db",
    "ffmpeg-win64.zip": "0c4ee6c694e9bffea27128ab543ae573466c5245d7d16c054e40115d7d743874",
    "winldd-win64.zip": "0069f0d11d4ad6df068a068c003d22fe7dbec192a47bba64b2e115e9c8ce41d8"
}


def bundled(name, digest):
    archive = os.environ.get("CHIVES_SOURCE_ARCHIVE")
    if archive:
        path = Path(archive).resolve().parent / "assets" / name
        if path.is_file() and core.file_hash(path) == digest:
            return path
    return None


@contextmanager
def browser_sources():
    assets = {name: path for name, digest in BROWSER_HASHES.items() if (path := bundled(name, digest))}
    if not assets:
        yield BROWSERS
        return

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            file = assets.get(urlsplit(self.path).path.rsplit("/", 1)[-1])
            if not file:
                self.send_error(404)
                return
            with file.open("rb") as stream:
                self.send_response(200)
                self.send_header("Content-Length", str(file.stat().st_size))
                self.end_headers()
                shutil.copyfileobj(stream, self.wfile)

    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield (f"http://127.0.0.1:{server.server_port}", *BROWSERS)
        finally:
            server.shutdown()
            thread.join()


class NetworkFailure(RuntimeError):
    """A transport failure that can recover without changing packages."""


def try_sources(label, sources, action):
    delay = 5
    while True:
        failures = []
        transient = False
        for source in sources:
            print(f"    {label} · {source}", flush=True)
            try:
                return action(source)
            except (RuntimeError, subprocess.CalledProcessError) as exc:
                transient |= isinstance(exc, NetworkFailure)
                failures.append(f"{source}: {exc}")
                print(f"    本次失败，{exc}", flush=True)
        if not transient:
            raise RuntimeError(f"{label} 所有来源均失败，请查看上方错误。\n" + "\n".join(failures))
        print(f"    {label} 网络中断，{delay} 秒后重新轮换。按 Ctrl+C 取消。", flush=True)
        time.sleep(delay)
        delay = min(delay * 2, 60)


def fetch_asset(sources, suffix, path, digest):
    local = bundled(path.name, digest)
    if local:
        shutil.copyfile(local, path)
        return
    try_sources(path.name, sources, lambda host: download(host + suffix, path, digest))


@contextmanager
def windows_registry(host):
    """Hand npm public package metadata and tarballs via Windows curl, not Node TLS."""
    # Restrict requests to registry package names. Never follow a client-supplied URL.
    package = r"(?:@[a-zA-Z0-9_~-][\w.~-]*/)?[a-zA-Z0-9_~-][\w.~-]*"
    slots = threading.BoundedSemaphore(3)
    interrupted = threading.Event()
    sources = (host, *(other for other in NPM_SOURCES if other != host))
    served = 0

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_GET(self):
            nonlocal served
            path = unquote(urlsplit(self.path).path)
            match = re.fullmatch(rf"/({package})(?:/-/([\w.+~-]+\.tgz))?", path, re.ASCII)
            if not match or self.headers.get("Host") != address:
                self.send_error(404)
                return
            name, tarball = match.groups()
            suffix = path if tarball else "/" + name.replace("/", "%2f")
            command = ["curl.exe", "-q", "--noproxy", "*", "--proto", "=https", "--proto-redir", "=https",
                       "-fsSL", "--connect-timeout", "8", "--max-time", "90", "--max-redirs", "5"]
            if not tarball:
                command += ["--compressed", "-H", "Accept: application/vnd.npm.install-v1+json"]
            with slots:
                transient = False
                for mirror in sources:
                    result = subprocess.run([*command, mirror + suffix], capture_output=True,
                                            creationflags=subprocess.CREATE_NO_WINDOW)
                    if result.returncode:
                        detail = result.stderr.decode(errors="replace")[-300:]
                        print(f"    {mirror}{suffix} · curl {result.returncode} {detail}", flush=True)
                        transient |= result.returncode in (5, 6, 7, 18, 28, 35, 52, 55, 56, 92) or bool(
                            re.search(r"\b(429|50[0234])\b", detail))
                        continue
                    body = result.stdout
                    try:
                        if tarball:
                            if not body.startswith(b"\x1f\x8b"):
                                raise ValueError("invalid archive")
                        else:
                            metadata = json.loads(body)
                            for version in metadata["versions"].values():
                                dist = version.get("dist", {})
                                if "tarball" in dist:
                                    filename = urlsplit(dist["tarball"]).path.rsplit("/", 1)[-1]
                                    # Keep integrity and shasum unchanged for npm verification.
                                    dist["tarball"] = f"http://{address}/{name}/-/{filename}"
                            body = json.dumps(metadata, separators=(",", ":")).encode()
                    except (ValueError, KeyError, TypeError, AttributeError):
                        print(f"    {mirror}{suffix} 返回的包格式异常，尝试其他镜像", flush=True)
                        continue
                    break
                else:
                    if transient:
                        interrupted.set()
                    self.send_error(502 if transient else 404)
                    return
                served += 1
                if served % 50 == 0:
                    print(f"    Windows curl.exe 已完成 {served} 次依赖请求", flush=True)
                self.send_response(200)
                self.send_header("Content-Type", "application/octet-stream" if tarball else "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        address = f"127.0.0.1:{server.server_port}"
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield "http://" + address
        except RuntimeError as exc:
            if interrupted.is_set():
                raise NetworkFailure(f"{host} 下载中断") from exc
            raise
        finally:
            server.shutdown()
            thread.join()


def discard_staging(path):
    """Do not let Windows long paths or locked files obscure the install failure."""
    target = str(path.absolute())
    if core.WINDOWS and not target.startswith("\\\\?\\"):
        target = "\\\\?\\UNC\\" + target[2:] if target.startswith("\\\\") else "\\\\?\\" + target
    try:
        shutil.rmtree(target)
    except OSError as exc:
        print(f"    临时目录清理未完成，保留原始错误：{exc}", flush=True)


def npm_command(args, cwd, env, label, host):
    scoped = dict(env, npm_config_registry=host + "/", npm_config_fetch_retries="2",
                  npm_config_fetch_retry_mintimeout="1500", npm_config_fetch_timeout="300000" if host.startswith("http://127.0.0.1:") else "45000",
                  npm_config_update_notifier="false")
    run(args, cwd, scoped, label)


def npm_run(args, cwd, env, label):
    try_sources(label, NPM_SOURCES, lambda host: npm_command(args, cwd, env, label, host))


def download(url, path, digest):
    proxy = os.environ.get("CHIVES_SETUP_PROXY")
    route = ["--noproxy", "localhost,127.0.0.1", "--proxy", proxy] if proxy else ["--noproxy", "*"]
    print(f"    下载 {path.name}", flush=True)
    command = ["curl.exe" if core.WINDOWS else "curl", "-q", *route, "--proto", "=https",
               "--proto-redir", "=https", "-fL", "--connect-timeout", "10", "--retry", "2",
               "--speed-limit", "1", "--speed-time", "90", "-o", str(path),
               "-w", "\\n    %{size_download} bytes · %{speed_download} B/s\\n", url]
    code = subprocess.run(command).returncode
    if code in (5, 6, 7, 18, 28, 35, 52, 55, 56, 92):
        raise NetworkFailure(f"{path.name} 网络中断 (curl {code})")
    if code:
        raise RuntimeError(f"{path.name} 下载失败 (curl {code})")
    if core.file_hash(path) != digest:
        raise RuntimeError(f"{path.name} 与官方 SHA-256 不匹配")


@contextmanager
def package_proxy(work):
    """Offer a loopback HTTP CONNECT endpoint to tools that only accept HTTP(S) proxies."""
    proxy = os.environ.get("CHIVES_SETUP_PROXY", "")
    uri = urlsplit(proxy)
    if not uri.scheme.startswith("socks"):
        yield proxy
        return
    wheel = work / "PySocks-1.7.1-py3-none-any.whl"
    fetch_asset(PYTHON_SOURCES, "/packages/8d/59/b4572118e098ac8e46e399a1dd0f2d85403ce8bbaad9ec79373ed6badaf9/" + wheel.name,
             wheel, "2725bd0a9925919b9b51739eea5f9e2bae91e83288108a9ad338b2e3a4435ee5")
    sys.path.insert(0, str(wheel))
    import socks

    class Tunnel(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_CONNECT(self):
            peer = urlsplit("//" + self.path)
            if not peer.hostname or peer.port != 443:
                self.send_error(403)
                return
            try:
                upstream = socks.create_connection(
                    (peer.hostname, peer.port), timeout=25,
                    proxy_type=socks.SOCKS4 if uri.scheme.startswith("socks4") else socks.SOCKS5,
                    proxy_addr=uri.hostname, proxy_port=uri.port or 1080,
                    proxy_rdns=uri.scheme in {"socks4a", "socks5h"},
                    proxy_username=unquote(uri.username or "") or None, proxy_password=unquote(uri.password or "") or None)
            except OSError:
                self.send_error(502)
                return
            with upstream:
                upstream.settimeout(None)
                self.send_response_only(200)
                self.end_headers()
                while True:
                    readable, _, _ = select.select([self.connection, upstream], [], [], 120)
                    if not readable:
                        return
                    for source in readable:
                        block = source.recv(65536)
                        if not block:
                            return
                        (upstream if source is self.connection else self.connection).sendall(block)

    with ThreadingHTTPServer(("127.0.0.1", 0), Tunnel) as server:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}"
        finally:
            server.shutdown()
            thread.join()


def package_env(env, proxy):
    env = {k: v for k, v in env.items() if k.lower() not in (
        "npm_config_registry", "npm_config_proxy", "npm_config_https_proxy",
        "npm_config_userconfig", "npm_config_globalconfig", "npm_config_offline")}
    bypass = ",".join(filter(None, [env.get("no_proxy") or env.get("NO_PROXY"), "localhost", "127.0.0.1", "::1"]))
    for key in ("http_proxy", "https_proxy", "all_proxy", "npm_config_https_proxy", "npm_config_proxy"):
        for spelling in (key, key.upper()):
            env.pop(spelling, None)
        if proxy:
            env[key] = proxy
            if not key.startswith("npm_"):
                env[key.upper()] = proxy
    env.update(no_proxy=bypass if proxy else "*", NO_PROXY=bypass if proxy else "*",
               npm_config_registry=NPM_REGISTRY, npm_config_audit="false", npm_config_fund="false",
               npm_config_offline="false", COREPACK_ENABLE_NETWORK="0", CI="true",
               PIP_CONFIG_FILE=os.devnull, PIP_INDEX_URL=PYPI, PIP_DISABLE_PIP_VERSION_CHECK="1",
               PLAYWRIGHT_DOWNLOAD_CONNECTION_TIMEOUT="45000")
    for key in ("PIP_NO_INDEX", "PIP_EXTRA_INDEX_URL", "PIP_FIND_LINKS", "PLAYWRIGHT_DOWNLOAD_HOST",
                "PLAYWRIGHT_CHROMIUM_DOWNLOAD_HOST", "PLAYWRIGHT_FFMPEG_DOWNLOAD_HOST", "PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD"):
        env.pop(key, None)
    env.update(PLAYWRIGHT_DOWNLOAD_HOST="https://registry.npmmirror.com/-/binary/playwright",
               PIP_DEFAULT_TIMEOUT="25", PIP_RETRIES="3")
    return env


def run(args, cwd, env, label, *, interactive=False):
    print("    "+label, flush=True)
    # Let pip, pnpm and Playwright report their own progress without console buffering.
    if interactive:
        with open("/dev/tty", "rb") as tty:
            subprocess.run(args, cwd=cwd, env=env, stdin=tty, check=True)
    else:
        with core.LOG.open("ab") as log:
            log.write(("\n"+label+"\n").encode())
            with subprocess.Popen(args, cwd=cwd, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT) as child:
                tail = b""
                while block := child.stdout.read1(8192):
                    tail = (tail + block)[-16384:]
                    log.write(block)
                    sys.stdout.buffer.write(block)
                    sys.stdout.buffer.flush()
                if child.wait():
                    if re.search(rb"ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|ENOTFOUND|"
                                 rb"ERR_SSL_DECRYPTION_FAILED_OR_BAD_RECORD_MAC|ERR_SSL_CIPHER_OPERATION_FAILED|"
                                 rb"timed? out|timeout error|record layer failure|connection reset|"
                                 rb"temporary failure|failed to fetch|network is unreachable|"
                                 rb"connection aborted|unexpected eof|dns error|socket hang up|"
                                 rb"failed to download|HTTP (?:429|50[0234])", tail, re.I):
                        raise NetworkFailure(f"{label} 网络中断，详见 {core.LOG}")
                    raise RuntimeError(f"{label}失败，详见 {core.LOG}")
    print("    ✓ "+label, flush=True)


def npm_pair(node):
    base = node.parent if core.WINDOWS else node.parent.parent / "lib"
    dirs = [base / "node_modules/npm"]
    npm = shutil.which("npm.cmd" if core.WINDOWS else "npm")
    if npm:
        prefix = core.check_output(npm, "root", "-g")
        if prefix:
            dirs.append(Path(prefix) / "npm")
    for folder in dirs:
        entry = folder / "bin/npm-cli.js"
        npx = entry.with_name("npx-cli.js")
        if entry.is_file() and npx.is_file() and core.check_output(node, entry, "--version") and core.check_output(node, npx, "--version"):
            return entry, npx
    return None


APT_SOURCES = ("https://mirrors.aliyun.com", "https://mirrors.cloud.tencent.com",
               "https://mirrors.tuna.tsinghua.edu.cn")


def apt_lines(host, distro, suite, arch):
    if not re.fullmatch("[a-z]+", suite) or arch not in ("amd64", "arm64"):
        raise RuntimeError("请通过系统软件源安装所需动态库")
    if distro == "ubuntu":
        repo = "ubuntu-ports" if arch == "arm64" else "ubuntu"
        entries = [(repo, suite + suffix, "main universe") for suffix in ("", "-updates", "-security")]
    elif distro == "debian":
        entries = [("debian", suite, "main"), ("debian", suite + "-updates", "main"),
                   ("debian-security", suite + "-security", "main")]
    else:
        raise RuntimeError("请使用本发行版的包管理器安装所需动态库")
    key = f"/usr/share/keyrings/{distro}-archive-keyring.gpg"
    return "".join(f"deb [signed-by={key}] {host}/{repo} {release} {parts}\n"
                   for repo, release, parts in entries)


def linux_packages(packages, work):
    import platform
    osinfo = platform.freedesktop_os_release()
    arch = subprocess.check_output(["dpkg", "--print-architecture"], text=True).strip()
    sudo = ["sudo"] if os.geteuid() else []
    if not packages or not all(re.fullmatch("[a-z0-9][a-z0-9.+-]+", p) for p in packages):
        raise RuntimeError("未能识别 Linux 动态库包名")
    with tempfile.TemporaryDirectory() as tmp:
        listing = Path(tmp) / "chives.list"
        def attempt(host):
            listing.write_text(apt_lines(host, osinfo["ID"], osinfo.get("VERSION_CODENAME", ""), arch))
            apt = [*sudo, "apt-get", "-o", f"Dir::Etc::sourcelist={listing}",
                   "-o", "Dir::Etc::sourceparts=-", "-o", "APT::Get::List-Cleanup=0",
                   "-o", "APT::Update::Error-Mode=any", "-o", "Acquire::Retries=2",
                   "-o", "Acquire::https::Timeout=20"]
            if sudo:
                run(["sudo", "-v"], work, os.environ, "确认安装系统依赖的权限", interactive=True)
            for args in (["update"], ["install", "--no-install-recommends", "-y", *packages]):
                run([*apt, *args], work, os.environ, "安装系统依赖")
        try_sources("Linux 系统依赖", APT_SOURCES, attempt)


def chromium_packages(python, env):
    # Capture the exact list selected by this Playwright build without changing
    # system state. Only the dry-run subprocess sees this apt-get replacement.
    with tempfile.TemporaryDirectory() as tmp:
        probe = Path(tmp) / "apt-get"
        probe.write_text("""#!/bin/sh
[ "$1" = install ] && [ "$2" = -s ] && [ "$3" = --no-install-recommends ] || exit 2
shift 3
printf '%s\\n' "$@" > "$CHIVES_APT_PACKAGES"
""")
        probe.chmod(0o700)
        result = Path(tmp) / "packages"
        subprocess.run([python, "-m", "playwright", "install-deps", "--dry-run", "chromium"],
                       env=dict(env, PATH=tmp + os.pathsep + env["PATH"], CHIVES_APT_PACKAGES=str(result)), check=True)
        return result.read_text().splitlines()


def ensure_linux_node(node, work):
    result = subprocess.run([node, "--version"], capture_output=True, text=True, timeout=10)
    if result.returncode == 0:
        return
    if "libatomic.so.1" not in result.stderr:
        raise RuntimeError("Node.js 无法启动：" + result.stderr.strip())
    apt = shutil.which("apt-get")
    sudo = shutil.which("sudo") if os.geteuid() != 0 else None
    if not apt or (os.geteuid() != 0 and not sudo):
        raise RuntimeError("Node.js 缺少 libatomic.so.1，请使用系统包管理器安装 libatomic 后重试")
    linux_packages(["libatomic1"], work)
    result = subprocess.run([node, "--version"], capture_output=True, text=True, timeout=10)
    if result.returncode:
        raise RuntimeError("安装 libatomic1 后 Node.js 仍无法启动：" + result.stderr.strip())


def get_node(root, work, platform):
    system, arch = platform.split("-")
    name = f"node-v{core.NODE_VERSION}-" + {"macos":"darwin","linux":"linux","windows":"win"}[system] + "-" + arch
    dest = root / "tools" / name
    private = dest / ("node.exe" if core.WINDOWS else "bin/node")
    for candidate in (shutil.which("node"), private):
        if not candidate or not Path(candidate).is_file():
            continue
        node = Path(candidate).resolve()
        if system == "linux" and candidate == private:
            ensure_linux_node(node, work)
        version = core.check_output(node, "-p", "process.versions.node+' '+process.arch")
        if re.fullmatch(r"26\.\d+\.\d+ "+arch, version):
            pair = npm_pair(node)
            if pair:
                print(f"    ✓ 复用 Node.js {version} 和 npm/npx", flush=True)
                return node, *pair
            # Repair a Node-only installation without replacing the host executable.
            print(f"    ✓ 复用 Node.js {version}，单独补齐 npm", flush=True)
            npm_dir = root / "tools/npm-11.19.1"
            if not npm_dir.exists():
                tar = work / "npm-11.19.1.tgz"
                fetch_asset(NPM_SOURCES, "/npm/-/"+tar.name, tar, NPM_SHA256)
                core.extract_tar(tar, work)
                (work / "package").rename(npm_dir)
            return node, npm_dir / "bin/npm-cli.js", npm_dir / "bin/npx-cli.js"
    archive = name + (".zip" if core.WINDOWS else ".tar.gz" if system=="macos" else ".tar.xz")
    file = work / archive
    fetch_asset(NODE_SOURCES, f"/v{core.NODE_VERSION}/{archive}", file, NODE_HASHES[platform])
    if core.WINDOWS:
        with zipfile.ZipFile(file) as bundle:
            bundle.extractall(work)
    else:
        core.extract_tar(file, work)
    (work / name).rename(dest)
    if system == "linux":
        ensure_linux_node(private, work)
    pair = npm_pair(private)
    if not pair:
        raise RuntimeError(f"Node.js 已解包，但 npm/npx 无法运行，请检查 {dest}")
    npm, npx = pair
    return private, npm, npx


def npm_install(node, npm, root, package, version, env):
    prefix = root / "tools" / (package.split("/")[-1].lstrip("@")+"-"+version)
    manifest = prefix / "node_modules" / package / "package.json"
    if manifest.is_file() and json.loads(manifest.read_text(encoding="utf-8"))["version"] == version:
        return manifest
    # Install into a new prefix, so a failed npm run cannot leave a reusable partial tree.
    (root / "tools").mkdir(parents=True, exist_ok=True)
    label = f"安装 {package} {version}" + (" · Windows curl.exe" if core.WINDOWS else "")

    def attempt(host):
        tmp = Path(tempfile.mkdtemp(dir=root / "tools"))
        staging = tmp / "prefix"
        try:
            with (windows_registry(host) if core.WINDOWS else nullcontext(host)) as registry:
                options = ["--maxsockets=3", "--replace-registry-host=never"] if core.WINDOWS else []
                npm_command([node, npm, "install", "--prefix", staging, "--no-save", "--no-package-lock",
                             *options, f"{package}@{version}"], root, env, label, registry)
            if not bin_entry(staging / manifest.relative_to(prefix), version, package.split("/")[-1]):
                raise RuntimeError(f"{package} 缺少匹配版本的启动文件")
            if prefix.exists():
                raise FileExistsError(f"工具目录已存在，请检查 {prefix}")
            staging.rename(prefix)
        finally:
            discard_staging(tmp)

    try_sources(label, NPM_SOURCES, attempt)
    return manifest


def bin_entry(manifest, version, name):
    if not manifest.is_file():
        return None
    info = json.loads(manifest.read_text(encoding="utf-8"))
    if info.get("version") != version:
        return None
    entry = info.get("bin", {})
    relative = entry if isinstance(entry, str) else entry.get(name)
    if relative:
        path = manifest.parent / relative
        if path.is_file():
            return path.resolve()
    return None


UV_NAME = "uv-0.11.25-py3-none-win_amd64.whl"
UV_PATH = "/packages/64/66/784f9fb457b640dbb96cdd175f4902235b42ffe740dbaee9ea5fc649d8b2/" + UV_NAME
UV_HASH = "560b0fbaa6356af533923a349658c21d4f410d16e835787d8a05da451d4ee859"


def windows_uv(python):
    # Bootstrap independently of Python's SSL stack. Verify before extraction.
    executable = python.parent / "uv.exe"
    with tempfile.TemporaryDirectory(dir=python.parent) as tmp:
        wheel = Path(tmp) / UV_NAME
        fetch_asset(PYTHON_SOURCES, UV_PATH, wheel, UV_HASH)
        with zipfile.ZipFile(wheel) as bundle:
            executable.write_bytes(bundle.read("uv-0.11.25.data/scripts/uv.exe"))
    return executable


def configure(root, release, node, npm, npx, proxy):
    config = {"node":str(node), "npx":str(npx), "npm_cache":str(root / "cache/npm")}
    paths = release / "runtime-paths.json"
    paths.write_text(json.dumps(config), encoding="utf-8")
    _, python, env = core.runtime(root, release)
    env = package_env(env, proxy)
    # Do not inherit user-level scoped registries or tokens for public packages.
    for key, name in (("npm_config_userconfig", "user.npmrc"), ("npm_config_globalconfig", "global.npmrc")):
        env[key] = str(release / ".venv" / name)
    projects = sorted(p.parent for p in (release / "packages").glob("*/pyproject.toml"))
    run([sys.executable, "-I", "-m", "venv", release/".venv"], release, env, "创建专用 Python 环境")

    for name in ("user.npmrc", "global.npmrc"):
        (release / ".venv" / name).write_text("")
    package_env_vars = env.copy()
    if core.WINDOWS:
        uv = windows_uv(python)
        package_env_vars = {k: v for k, v in env.items() if not k.upper().startswith("UV_")}
        package_env_vars.update(UV_CACHE_DIR=str(root / "cache/uv"), UV_HTTP_TIMEOUT="45",
                                UV_HTTP_RETRIES="3", UV_CONCURRENT_DOWNLOADS="3")

    def install_python(label, *args):
        def attempt(host):
            index = host + "/simple"
            if core.WINDOWS:
                command = [uv, "pip", "install", "--no-config", "--no-python-downloads",
                           "--python", python, "--default-index", index]
            else:
                command = [python, "-I", "-m", "pip", "install", "--index-url", index]
            tool = "uv" if core.WINDOWS else "pip"
            run([*command, *args], release, dict(package_env_vars, PIP_INDEX_URL=index),
                f"{label} · {tool} · {index}")
        try_sources(label, PYTHON_SOURCES, attempt)

    install_python("配置 Python 依赖", "qrcode[pil]", "cryptography>=42", "websockets>=15,<17",
                *(x for p in projects for x in ("-e", p)))
    core.link_projects(projects, release, env)
    manager = json.loads((release / "package.json").read_text())["packageManager"].split("@")[1].split("+")[0]
    pnpm = shutil.which("pnpm.cmd" if core.WINDOWS else "pnpm")
    if pnpm and core.check_output(pnpm, "--version", env=env) == manager:
        command = [pnpm]
        print(f"    ✓ 复用 pnpm {manager}", flush=True)
    else:
        manifest = npm_install(node, npm, root, "pnpm", manager, env)
        entry = bin_entry(manifest, manager, "pnpm")
        if not entry:
            raise RuntimeError("pnpm 包缺少启动文件")
        command = [node, entry]
    npm_run([*command, "install", "--frozen-lockfile", "--store-dir", root/"cache/pnpm"], release, env, "按锁文件安装工作台依赖")
    run([*command, "-r", "--filter", "./apps/*", "--filter", "./packages/acp-client", "--filter", "./packages/chives-mcp",
         "run", "build"], release, env, "构建工作台和服务")
    user,_=core.storage_directories(root)
    pin=user/'harness/dsh/version';old=(root/'ready').read_text().strip() if (root/'ready').exists() else ''
    initial=release/'config/dsh-version'
    if old and Path(old).name==old and old not in ('.','..') and (root/'releases'/old/'config/dsh-version').is_file():initial=root/'releases'/old/'config/dsh-version'
    version=(pin if pin.is_file() else initial).read_text().strip()
    if not re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+(?:[-+][A-Za-z0-9.+-]+)?',version):raise ValueError('本机 DSH 版本无效')
    if not pin.exists():pin.parent.mkdir(parents=True,exist_ok=True);pin.write_text(version+'\n')
    config['dsh_version']=version
    prefix = core.check_output(node, npm, "root", "-g", env=env)
    dsh = bin_entry(Path(prefix)/"@deepseek-ai/dsh/package.json", version, "dsh") if prefix else None
    if not dsh:
        dsh = bin_entry(npm_install(node, npm, root, "@deepseek-ai/dsh", version, env), version, "dsh")
    if not dsh:
        raise RuntimeError("DSH 包缺少启动文件")
    config["dsh_js"] = str(dsh)
    paths.write_text(json.dumps(config), encoding="utf-8")
    # Local source files receive the paths for this machine only.
    core.portable_paths(release, python, direct_dsh=True)
    runtime_dir = release/"runtime/ms-playwright"
    runtime_dir.mkdir(parents=True, exist_ok=True)
    install_python("配置 Playwright", "--target", runtime_dir/"python", "playwright==1.65.2")
    browser_env = {**env, "PYTHONPATH":str(runtime_dir/"python")}
    previous = root / "ready"
    earlier = []
    if previous.is_file():
        old = previous.read_text().strip()
        if old and Path(old).name == old:
            earlier.append(root/"releases"/old/"runtime/ms-playwright/browsers")
    if not core.reuse_browser(release, earlier):
        with browser_sources() as sources:
            try_sources("Chromium、Headless Shell 和 FFmpeg", sources, lambda host: run(
                [python, "-m", "playwright", "install", "chromium"], release,
                dict(browser_env, PLAYWRIGHT_DOWNLOAD_HOST=host), "准备浏览器组件"))
    probe = subprocess.run([python, "-s", "-c", core.BROWSER_CHECK], env=browser_env, capture_output=True)
    if probe.returncode:
        details = probe.stderr.decode(errors="replace")
        if not sys.platform.startswith("linux") or not any(msg in details for msg in ("Missing libraries", "install-deps", "shared libraries")):
            raise RuntimeError("Chromium 启动失败："+details[-3000:])
        linux_packages(chromium_packages(python, browser_env), release)
        run([python, "-s", "-c", core.BROWSER_CHECK], release, browser_env, "检查 Chromium 运行环境")
    if (release / "scripts/user_archive.py").is_file():
        run([python, "scripts/user_archive.py", "--data", env["CHIVES_DATA_DIR"], "init"], release, env, "初始化共享用户档案")


def install(root, archive, platform, expected=None, rebuild=False):
    if platform not in NODE_HASHES or (root/".git").exists() or (root/"package.json").exists():
        raise RuntimeError("平台或安装目录不适用")
    (root/"logs").mkdir(exist_ok=True)
    (root/"tools").mkdir(exist_ok=True)
    core.LOG = root/"logs/install.log"
    releases = root/"releases"
    releases.mkdir(exist_ok=True)
    work = archive.parent
    with tarfile.open(archive) as bundle:
        commit = bundle.pax_headers.get("comment", "")
        ident = commit if re.fullmatch("[a-f0-9]{40}", commit) else core.file_hash(archive)
        release = releases / ("main-"+ident[:16]+"-"+platform)
        prefix=bundle.next().name
        if prefix not in ("chives-main","chives-"+commit) or expected is not None and commit!=expected:
            raise ValueError("GitHub 快照版本不符")
        if rebuild and release.exists():
            import uuid
            release=releases/("main-"+ident[:16]+"-"+uuid.uuid4().hex[:8]+"-"+platform)
        existing = (release/".installed").is_file()
        if not existing:
            dest = work / "source"
            core.assert_blank_application_archive(bundle, prefix=prefix)
            bundle.extractall(dest, filter="data")
            app = dest / prefix
            for required in ("pnpm-lock.yaml", "package.json", "scripts/chives_cli.py"):
                if not (app / required).is_file():
                    raise RuntimeError("仓库快照缺少 "+required)
            node, npm, npx = get_node(root, work, platform)
            if release.exists():
                raise RuntimeError(f"上次安装未完成，请先移走 {release}")
            app.rename(release)
            try:
                print("    ✓ 源码及运行环境已就绪", flush=True)
                core.stage(5, "安装项目依赖并构建")
                # Capture the distributed bytes before the installer adapts paths for this machine.
                import runpy
                updater=Path(__file__).resolve().parents[2]/"scripts/repository_update.py"
                if not updater.is_file():updater=release/"scripts/repository_update.py"
                manifest_tools=runpy.run_path(str(updater)) if updater.is_file() else None
                if manifest_tools:
                    with tarfile.open(archive) as fresh:original=manifest_tools["inspect_bundle"](fresh,prefix)
                with package_proxy(work) as proxy:
                    configure(root, release, node, npm, npx, proxy)
                shutil.copyfile(core.__file__, release/"install.py")
                if manifest_tools:manifest_tools["manifest"](release,commit,original)
                (release/".installed").touch()
            except BaseException:
                discard_staging(release)
                raise
        else:
            node, python, _ = core.runtime(root, release)
            if not core.check_output(node, "--version") or not core.check_output(python, "-V"):
                raise RuntimeError(f"原版运行环境已失效，请检查 {release}")
            print("    ✓ 复用本机运行环境", flush=True)
            core.stage(5, "复用同一仓库快照的已安装依赖和工作台")
            print("    ✓ 已构建", flush=True)
    core.product_version(release)
    if os.environ.get("CHIVES_INSTALL_BUILD_ONLY") == "1":
        print("    ✓ 源码安装环境检查通过（5/6）；本次仅验收安装。")
        return
    core.activate(root, release)


if __name__ == "__main__":
    try:
        install(Path(sys.argv[1]).resolve(), Path(sys.argv[2]).resolve(), sys.argv[3])
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError, tarfile.TarError) as exc:
        sys.exit(f"安装未完成 · {core.CURRENT}\n{exc}")
