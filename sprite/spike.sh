#!/usr/bin/env bash
# Run once inside the "forkcast" Sprite before anything else. Proves the connectors, forks and network policy work
# on this plan, using two short-lived Sprites and no model requests. Save the Sprites token first, with sprite/set-token.ps1.
set -uo pipefail
V='Sprites-Api-Version: 2026-12-01'; J='content-type: application/json'
TOKEN_FILE=${SPRITES_TOKEN_FILE:-$HOME/.forkcast/sprites-token}
pass=0; fail=0
check() { if [ "$2" = "$3" ]; then echo "  ok    $1"; pass=$((pass+1)); else echo "  FAIL  $1 (wanted '$3', got '${2:0:300}')"; fail=$((fail+1)); fi; }

echo "== Connectors this Sprite can use"
for u in http://sprite.internal/v1/gateway/list https://api.sprites.dev/v1/gateway/list; do
  curl -sf -m 15 "$u" -o /tmp/gw.json && { echo "  list: $u"; break; }
done
base() { node -e "
  const j=JSON.parse(require('fs').readFileSync('/tmp/gw.json','utf8')); const l=j.connected||j.connections||j.data||(Array.isArray(j)?j:[]);
  const h=l.find(e=>[e.provider,e.name].includes('$1'));
  console.log(h?(h.gateway_base_url||h.base_url):'')" 2>/dev/null; }
O=$(base openrouter); M=$(base gemini); G=$(base github)
echo "  openrouter=${O:-none}"; echo "  gemini=${M:-none}"; echo "  github=${G:-none}"

echo "== Model (listing models costs nothing)"
if [ -n "$O" ]; then
  R=none; for p in "" /v1 /api/v1; do curl -sf -m 20 "$O$p/models" 2>/dev/null | head -c 200 | grep -q '"data"' && { R="$p"; break; }; done
  [ "$R" = none ] && check "OpenRouter lists models" none found || { check "OpenRouter lists models" found found; echo "  path prefix: '${R}'"; curl -s -m 20 "$O$R/key" | grep -o '"free_model_daily_requests":{[^}]*}'; }
fi
[ -n "$M" ] && check "Gemini lists models" "$(curl -s -m 20 -o /dev/null -w '%{http_code}' "$M/v1beta/models?pageSize=1")" 200
[ -z "$O$M" ] && check "A model connector is set up" none found

echo "== GitHub"
check "GitHub answers" "$(curl -s -m 20 -o /dev/null -w '%{http_code}' "$G/user" -H 'accept: application/vnd.github+json')" 200

echo "== Sprites API"
A=https://api.sprites.dev/v1/sprites
[ -r "$TOKEN_FILE" ] || { echo "  No Sprites token at $TOKEN_FILE. Run sprite/set-token.ps1 on your computer first."; exit 1; }
api() { curl -s -H "$V" -H "Authorization: Bearer $(cat "$TOKEN_FILE")" "$@"; }
cleanup() { for n in fc-spike-a fc-spike; do api -m 60 -o /dev/null -X DELETE "$A/$n"; done; }
trap cleanup EXIT
out() { node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const e=s.split('\n').filter(Boolean).map(l=>{try{return JSON.parse(l)}catch{return{}}});const x=e.find(x=>x.type==='exec');console.log(x?(x.stdout||'').trim():s.slice(0,300))})"; }
run() { api -m 120 -X POST "$A/$1/exec" -H "$J" -d "{\"argv\":[\"bash\",\"-c\",\"$2\"],\"timeout_ms\":60000,\"stream\":false}" | out; }
check "Create a Sprite" "$(api -m 120 -o /tmp/r -w '%{http_code}' -X POST "$A" -H "$J" -d '{"name":"fc-spike","wait_for_capacity":true}')" 201
check "Run a command" "$(run fc-spike 'echo hello > hello.txt; cat hello.txt')" hello
check "Close the network" "$(api -m 60 -o /tmp/r -w '%{http_code}' -X POST "$A/fc-spike/policy/network" -H "$J" -d '{"rules":[{"include":"package-registries"}]}')" 200
CP=$(api -m 120 -X POST "$A/fc-spike/checkpoint" -H "$J" -d '{"comment":"spike"}' | tee /tmp/cp | grep -oE '\bv[0-9]+\b' | tail -1)
echo "  checkpoint: ${CP:-$(head -c 300 /tmp/cp)}"
T=$(date +%s%N); api -m 120 -X POST "$A/fc-spike/fork" -H "$J" -d "{\"id\":\"$CP\",\"new_sprite_name\":\"fc-spike-a\"}" -o /tmp/fork
echo "  fork took $(( ($(date +%s%N)-T)/1000000 )) ms"
check "The fork has the file from the checkpoint" "$(run fc-spike-a 'cat hello.txt')" hello
check "The fork reaches npm" "$(run fc-spike-a 'curl -s -m 15 -o /dev/null -w %{http_code} https://registry.npmjs.org/ms')" 200
check "The fork can't reach other sites" "$(run fc-spike-a 'curl -s -m 10 -o /dev/null https://example.com && echo open || echo closed')" closed
check "The fork can't use connectors" "$(run fc-spike-a 'curl -s -m 10 http://sprite.internal/v1/gateway/list | grep -q gateway_base_url && echo reachable || echo none')" none
check "Write a file" "$(api -m 60 -o /dev/null -w '%{http_code}' -X PUT "$A/fc-spike-a/fs/write?path=/tmp/x&mode=0644" --data-binary abc)" 200
check "Keep-awake lease" "$(sprite-env keep-awake --for 1m >/dev/null 2>&1 && echo yes || echo no)" yes

echo "== $pass ok, $fail failed. The two test Sprites are being removed."
[ "$fail" = 0 ]
