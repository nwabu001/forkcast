# Makes the limited token for the "sprites-api" connector and puts it on the clipboard. Run it on your own computer.
# It asks for a full Sprites token (from: fly tokens create sprites) without showing it, and saves nothing to disk.
# The new token can only manage Sprites whose names start with fc-, may create 80 of them in all, and expires in 9 days.
$ErrorActionPreference = 'Stop'
$secret = Read-Host 'Paste the full Sprites token (it stays hidden)' -AsSecureString
$root = (New-Object System.Net.NetworkCredential('', $secret)).Password.Trim()
$body = @{
  description = 'forkcast'; ttl = 777600; name_prefix = 'fc-'; max_sprites = 80
  sprites = @{ '*' = @('read', 'create', 'start', 'exec', 'fs', 'checkpoint', 'fork', 'update', 'destroy') }
} | ConvertTo-Json -Depth 4
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$made = Invoke-RestMethod -Method Post -Uri 'https://api.sprites.dev/v1/tokens' -ContentType 'application/json' -Body $body -Headers @{
  Authorization = "Bearer $root"; 'Sprites-Api-Version' = '2026-12-01'
}
Set-Clipboard -Value $made.token
Write-Host "Copied. Paste it into 'Access token' in the connector form, which adds 'Bearer' itself. It expires $($made.expires_at)."
