#!/usr/bin/env bash
# Run once inside the "forkcast" Sprite before anything else. Proves the connectors, forks and network policy work
# on this plan, using two short-lived Sprites and no model requests. Nothing here needs a key on the Sprite.
set -uo pipefail
V='Sprites-Api-Version: 2026-12-01'; J='content-type: application/json'
P=${FORKCAST_SPRITES_PATH_PREFIX:-/v1}
pass=0; fail=0
check() { if [ "$2" = "$3" ]; then echo "  ok    $1"; pass=$((pass+1)); else echo "  FAIL  $1 (wanted '$3', got '${2:0:300}')"; fail=$((fail+1)); fi; }

echo "== Connectors this Sprite can use"
for u in http://sprite.internal/v1/gateway/list https://api.sprites.dev/v1/gateway/list; do
  curl -sf -m 15 "$u" -o /tmp/gw.json && { echo "  list: $u"; break; }
done
base() { node -e "
  const j=JSON.parse(require('fs').readFileSync('/tmp/gw.json','utf8')); const l=j.connected||j.connections||j.data||(Array.isArray(j)?j:[]);
  const h=l.find(e=>[e.provider,e.name].includes('$1')) || ('$1'==='sprites-api' && l.find(e=>e.provider==='custom_api' && /sprites/i.test(e.name||'')));
  console.log(h?(h.gateway_base_url||h.base_url):'')" 2>/dev/null; }
O=$(base openrouter); M=$(base gemini); G=$(base github); S=${FORKCAST_GATEWAY_SPRITES_API:-$(base sprites-api)}
echo "  openrouter=${O:-none}"; echo "  gemini=${M:-none}"; echo "  github=${G:-none}"; echo "  sprites-api=${S:-none}"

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
A="$S$P/sprites"
cleanup() { for n in fc-spike-a fc-spike; do curl -s -m 60 -o /dev/null -X DELETE "$A/$n" -H "$V"; done; }
trap cleanup EXIT
out() { node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const e=s.split('\n').filter(Boolean).map(l=>{try{return JSON.parse(l)}catch{return{}}});const x=e.find(x=>x.type==='exec');console.log(x?(x.stdout||'').trim():s.slice(0,300))})"; }
run() { curl -s -m 120 -X POST "$A/$1/exec" -H "$V" -H "$J" -d "{\"argv\":[\"bash\",\"-c\",\"$2\"],\"timeout_ms\":60000,\"stream\":false}" | out; }
check "Create a Sprite" "$(curl -s -m 120 -o /tmp/r -w '%{http_code}' -X POST "$A" -H "$V" -H "$J" -d '{"name":"fc-spike","wait_for_capacity":true}')" 201
check "Run a command" "$(run fc-spike 'echo hello > hello.txt; cat hello.txt')" hello
check "Close the network" "$(curl -s -m 60 -o /tmp/r -w '%{http_code}' -X POST "$A/fc-spike/policy/network" -H "$V" -H "$J" -d '{"rules":[{"include":"package-registries"}]}')" 200
CP=$(curl -s -m 120 -X POST "$A/fc-spike/checkpoint" -H "$V" -H "$J" -d '{"comment":"spike"}' | tee /tmp/cp | grep -oE '\bv[0-9]+\b' | tail -1)
echo "  checkpoint: ${CP:-$(head -c 300 /tmp/cp)}"
T=$(date +%s%N); curl -s -m 120 -X POST "$A/fc-spike/fork" -H "$V" -H "$J" -d "{\"id\":\"$CP\",\"new_sprite_name\":\"fc-spike-a\"}" -o /tmp/fork
echo "  fork took $(( ($(date +%s%N)-T)/1000000 )) ms"
check "The fork has the file from the checkpoint" "$(run fc-spike-a 'cat hello.txt')" hello
check "The fork reaches npm" "$(run fc-spike-a 'curl -s -m 15 -o /dev/null -w %{http_code} https://registry.npmjs.org/ms')" 200
check "The fork can't reach other sites" "$(run fc-spike-a 'curl -s -m 10 -o /dev/null https://example.com && echo open || echo closed')" closed
check "The fork can't use connectors" "$(run fc-spike-a 'curl -s -m 10 http://sprite.internal/v1/gateway/list | grep -q openrouter/ && echo reachable || echo none')" none
check "Write a file" "$(curl -s -m 60 -o /dev/null -w '%{http_code}' -X PUT "$A/fc-spike-a/fs/write?path=/tmp/x&mode=0644" -H "$V" --data-binary abc)" 200
check "Keep-awake lease" "$(sprite-env keep-awake --for 1m >/dev/null 2>&1 && echo yes || echo no)" yes

echo "== $pass ok, $fail failed. The two test Sprites are being removed."
[ "$fail" = 0 ]
