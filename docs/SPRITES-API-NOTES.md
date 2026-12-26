# Sprites API calls Forkcast makes

Source: Fly.io docs read on Dec 26, 2026 (quickstart, checkpoints, filesystem, services, connectors). The cloud sandbox Forkcast was built in cannot reach `api.sprites.dev`, so **these calls were checked against the docs and unit tests, not against the live API.** Run `sprite/spike.sh` inside the `forkcast` Sprite first (HANDOVER, Day 0) and correct anything below that differs.

All calls send `Sprites-Api-Version: 2026-12-01`. Through the Custom API connector the base is `<gateway_base_url of sprites-api>` + `FORKCAST_SPRITES_PATH_PREFIX` (default `/v1`). With the fallback token it is `https://api.sprites.dev/v1` with `Authorization: Bearer $SPRITES_TOKEN`.

| Step | Call | Code |
|---|---|---|
| Exists | `GET /sprites/{name}` (404 = no) | `RemoteDriver.exists` |
| Create | `POST /sprites` `{"name","labels":["forkcast"],"wait_for_capacity":true}` | `create` |
| Exec | `POST /sprites/{name}/exec` `{"argv":["bash","-c",…],"timeout_ms","stream":false,"max_output_bytes"}` → final event `exit_status, stdout, stderr, truncated`; errors can arrive as `{"type":"error"}` with HTTP 200 | `exec` |
| Read file | `GET /sprites/{name}/fs/read?path=…&workingDir=/home/sprite` | `readFile` |
| Write file | `PUT /sprites/{name}/fs/write?path=…&workingDir=/home/sprite&mkdir=true` (raw body) | `writeFile` |
| Checkpoint | `POST /sprites/{name}/checkpoint` `{"comment"}` → NDJSON, last event `complete` ("Checkpoint v8 created"); falls back to `GET /sprites/{name}/checkpoints` (newest first) | `checkpoint` |
| Fork | `POST /sprites/{source}/fork` `{"id":"v8","new_sprite_name":"fc-…-f1"}` | `fork` |
| Egress | `PUT /sprites/{name}/policy/network` `{"rules":[{"action":"allow","domain":…},{"action":"deny","domain":"*"}]}` | `restrictEgress` |
| Destroy | `DELETE /sprites/{name}` | `destroy` |

Things to confirm on Day 0:
1. The Custom API connector can wrap `https://api.sprites.dev` (base URL and whether the connector adds `/v1`). If its base already ends in `/v1`, set `FORKCAST_SPRITES_PATH_PREFIX=` (empty).
2. The deny-all egress rule syntax (`"domain":"*"`). If rejected, check `GET /sprites/{name}/policy/network` for the shape and adjust `restrictEgress`. A failure here is logged as a warning and does not stop a forecast.
3. Whether `/fork` returns before the new Sprite is ready (the driver polls `exists` for 30 s).
4. Rate limit: checkpoint, restore and fork are limited to 30 per minute; Forkcast forks sequentially.
