#!/bin/bash
# Only for isolated Linux staging. No externally reachable listener or production database.
set -euo pipefail
cd /opt/chives-hub/casdoor-4.37.0
echo '3575610525be24fde48118398ffb728197fda341a35cff5e9eab5ad3cb3bb680  casdoor437.tgz' |sha256sum -c -
work=$(mktemp -d "$PWD/run.XXXXXXXX")
unit=chives-casdoor-check-${work##*.}
trap 'systemctl stop "$unit" >/dev/null 2>&1 || true; [[ "$work" == "$PWD"/run.???????? ]] && rm -rf -- "$work"' EXIT
tar -xzf casdoor437.tgz -C "$work" --no-same-owner
chmod 755 "$work"
install -m644 casdoor-stage.json "$work/init_data.json"
ln -s /tmp "$work/logs"
sed -i -e 's/\r$//' -e 's/^driverName =.*/driverName = sqlite/' -e 's|^dataSourceName =.*|dataSourceName = /tmp/identity.db|' -e 's/^runmode =.*/runmode = prod/' -e 's/^defaultLanguage =.*/defaultLanguage = zh/' -e 's/^httpport =.*/httpport = 18648/' "$work/conf/app.conf"
echo 'httpaddr = 127.0.0.1' >>"$work/conf/app.conf"
systemd-run --quiet --collect --unit="$unit" --working-directory="$work" -p DynamicUser=yes -p PrivateNetwork=yes -p PrivateTmp=yes -p ProtectSystem=strict -p ProtectHome=yes -p NoNewPrivileges=yes -p MemoryMax=512M -p CPUQuota=60% -p RuntimeMaxSec=120 "$work/casdoor"
base=http://127.0.0.1:18648
for i in {1..45}; do
 pid=$(systemctl show -p MainPID --value "$unit")
 if [[ "$pid" =~ ^[1-9][0-9]*$ ]] && nsenter -t "$pid" -n curl -fs "$base/api/health" >/dev/null; then break; fi
 if ((i>3)) && ! systemctl is-active --quiet "$unit"; then exit 1; fi
 sleep 1
done
test "$pid" -gt 0
test "$(readlink /proc/$pid/ns/net)" != "$(readlink /proc/self/ns/net)"
inside(){ nsenter -t "$pid" -n curl --max-time 5 -fsS "$base$1"; }
inside /.well-known/openid-configuration |python3 -c 'import json,sys;d=json.load(sys.stdin);print({k:d.get(k) for k in ("issuer","authorization_endpoint","token_endpoint","jwks_uri","code_challenge_methods_supported","id_token_signing_alg_values_supported")});assert "S256" in d["code_challenge_methods_supported"] and "RS256" in d["id_token_signing_alg_values_supported"];assert all(d.get(k) for k in ("authorization_endpoint","token_endpoint","jwks_uri"))'
inside /.well-known/jwks |python3 -c 'import json,sys;keys=json.load(sys.stdin)["keys"];assert keys and all("d" not in k for k in keys);print("public key types",sorted(set(k["kty"] for k in keys)))'
nsenter -t "$pid" -m python3 - /tmp/identity.db <<'PY'
import sys,sqlite3
db=sqlite3.connect('file:'+sys.argv[1]+'?mode=ro',uri=True)
import json
db.row_factory=sqlite3.Row
a=db.execute("select * from application where name='chives-desktop-stage'").fetchone()
assert a['organization']=='chives-stage' and a['disable_signin'] and not a['enable_sign_up'] and not a['enable_guest_signin']
assert json.loads(a['grant_types'])==['authorization_code']
assert json.loads(a['redirect_uris'])==['http://127.0.0.1/callback']
assert [(m['name'],m['rule']) for m in json.loads(a['signin_methods'])]==[('Verification code','Phone only')]
assert db.execute("select count(*) from organization where name='chives-stage'").fetchone()[0]==1
print('PASS isolated Chives organization, code grant, phone-only method, login and signup disabled')
PY
nsenter -t "$pid" -n runuser -u chives-hub-stage -- node casdoor-callback-test.mjs
