# Sprites API calls Forkcast makes

Source: Fly.io's Sprites 2 docs and the OpenAPI description for `2026-12-01`, read on Dec 27, 2026. New organisations start on Sprites 2. **These calls were checked against the docs and unit tests, not yet against the live API.** Run `sprite/spike.sh` inside the `forkcast` Sprite first and correct anything below that differs.

All calls send `Sprites-Api-Version: 2026-12-01`. Through the Custom API connector the base is `<gateway_base_url of sprites-api>` + `FORKCAST_SPRITES_PATH_PREFIX` (default `/v1`). With the fallback token it is `https://api.sprites.dev/v1` with `Authorization: Bearer $SPRITES_TOKEN`.

| Step | Call | Code |
|---|---|---|
| Connectors | `GET http://sprite.internal/v1/gateway/list`, then the Sprites 1 address `https://api.sprites.dev/v1/gateway/list` | `SpritesGateway.list` |
| Exists | `GET /sprites/{name}` (404 or status `deleting` = no) | `RemoteDriver.exists` |
| List | `GET /sprites?prefix=fc-` | `list` |
| Create | `POST /sprites` `{"name","labels":["forkcast"],"wait_for_capacity":true}` | `create` |
| Exec | `POST /sprites/{name}/exec` `{"argv","timeout_ms","stream":false,"max_output_bytes"}` → one JSON event per line, ending in `exec` (`exit_status, stdout, stderr, truncated`) or `error` with HTTP 200. `exec_timeout` is returned as a failed command | `exec` |
| Read file | No read endpoint in this version: `cat` through exec, up to 10 MB | `readFile` |
| Write file | `PUT /sprites/{name}/fs/write?path=/tmp/…&mode=0644` (raw body, max 16 MiB, written as root), then `cat` into place as the sprite user | `writeFile` |
| Checkpoint | `POST /sprites/{name}/checkpoint` `{"comment"}` → events, last `complete`; falls back to `GET /sprites/{name}/checkpoints` | `checkpoint` |
| Fork | `POST /sprites/{source}/fork` `{"id":"v8","new_sprite_name":"fc-…-f1"}` → events, last `fork`. `409 fork_source_busy` is retried | `fork` |
| Network | `POST /sprites/{name}/policy/network` `{"rules":[{"include":"package-registries"}]}`. Any rule closes the rest. Forks inherit it, so it is set once on the base | `restrictEgress` |
| Destroy | `DELETE /sprites/{name}`, then wait for 404, because it finishes in the background | `destroy` |
| Keep awake | `sprite-env keep-awake --for 15m`, renewed every 10 minutes during a forecast | `sprites/awake.ts` |

`429` and `503` are retried after `Retry-After`. A command that may already have started is never sent twice.

To confirm in the spike:
1. A Custom API connector can wrap `https://api.sprites.dev` from a Sprites 2 Sprite, and whether its base already ends in `/v1` (then set `FORKCAST_SPRITES_PATH_PREFIX=`). If it can't, use the `SPRITES_TOKEN` fallback and say so in the README.
2. The path behind the OpenRouter connector. `server/model/openrouter.ts` finds it with `GET /models`; `FORKCAST_OPENROUTER_PREFIX` overrides it.
3. That connectors, forks and network policies all work on the Free plan. The docs don't list them as excluded.
