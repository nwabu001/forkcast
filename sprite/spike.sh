#!/usr/bin/env bash
# Day 0 check, run inside the "forkcast" Sprite. Proves the connectors work before anything else.
# Prints what each step returned; nothing here needs a key on the Sprite.
set -uo pipefail
V='Sprites-Api-Version: 2026-12-01'
echo "== Connectors this Sprite can use"
curl -s https://api.sprites.dev/v1/gateway/list | tee /tmp/gw.json | head -c 2000; echo
base() { node -e "const j=JSON.parse(require('fs').readFileSync('/tmp/gw.json','utf8'));const l=[...(j.connected||j.connections||j.data||[])];const h=l.find(e=>[e.provider,e.name].includes('$1'));console.log(h?h.gateway_base_url:'')"; }
A=$(base anthropic); G=$(base github); S=${FORKCAST_GATEWAY_SPRITES_API:-$(base sprites-api)}
echo "anthropic=$A"; echo "github=$G"; echo "sprites-api=$S"

echo "== Anthropic: list models"
curl -s "$A/v1/models?limit=5" -H 'anthropic-version: 2023-06-01' | head -c 600; echo
echo "== GitHub: who am I"
curl -s "$G/user" -H 'accept: application/vnd.github+json' | head -c 300; echo

echo "== Sprites API through the Custom API connector"
P=${FORKCAST_SPRITES_PATH_PREFIX:-/v1}
curl -s -X POST "$S$P/sprites" -H "$V" -H 'content-type: application/json' -d '{"name":"fc-spike","wait_for_capacity":true}' | head -c 400; echo
curl -s -X POST "$S$P/sprites/fc-spike/exec" -H "$V" -H 'content-type: application/json' -d '{"argv":["bash","-c","uname -a && echo hello > /home/sprite/hello.txt"],"stream":false}' | head -c 400; echo
curl -s -X POST "$S$P/sprites/fc-spike/checkpoint" -H "$V" -H 'content-type: application/json' -d '{"comment":"spike"}' | tail -c 400; echo
CP=$(curl -s "$S$P/sprites/fc-spike/checkpoints" -H "$V" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{try{console.log(JSON.parse(s)[0].id)}catch{console.log('')}})")
echo "checkpoint=$CP"
curl -s -X POST "$S$P/sprites/fc-spike/fork" -H "$V" -H 'content-type: application/json' -d "{\"id\":\"$CP\",\"new_sprite_name\":\"fc-spike-a\"}" | head -c 400; echo
sleep 3
curl -s "$S$P/sprites/fc-spike-a/fs/read?path=hello.txt&workingDir=/home/sprite" -H "$V"; echo
curl -s -X PUT "$S$P/sprites/fc-spike-a/policy/network" -H "$V" -H 'content-type: application/json' -d '{"rules":[{"action":"allow","domain":"registry.npmjs.org"},{"action":"deny","domain":"*"}]}' | head -c 300; echo
curl -s -X DELETE "$S$P/sprites/fc-spike-a" -H "$V"; curl -s -X DELETE "$S$P/sprites/fc-spike" -H "$V"
echo "== Done. If the fork printed 'hello', Forkcast's remote driver will work as written."
