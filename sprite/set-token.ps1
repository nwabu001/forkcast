# Saves Forkcast's limited Sprites token inside the "forkcast" Sprite. Run it on your own computer, logged in with fly auth login.
# Make the token first: Fly.io dashboard > Sprites > Tokens > settings: name prefix fc-, max sprites 80, expires after 7 days.
# It is typed hidden, goes straight to one private file on that Sprite, and is not saved on this computer.
param([string]$Org = 'nsol', [string]$Sprite = 'forkcast')
$ErrorActionPreference = 'Stop'
$fly = Join-Path $HOME '.fly\bin\flyctl.exe'; if (-not (Test-Path $fly)) { $fly = 'fly' }
while ($true) {
  $secret = Read-Host 'Paste the limited Sprites token, then press Enter (it stays hidden)' -AsSecureString
  $token = (New-Object System.Net.NetworkCredential('', $secret)).Password.Trim()
  if ($token -match '^(FlyV1 )?fm2_') { break }
  Write-Host 'That is not a Sprites token: a real one is long and starts with fm2_. Nothing was saved. Copy it again and retry, or press Ctrl+C to stop.'
}
$save = 'umask 077; mkdir -p ~/.forkcast; f=~/.forkcast/sprites-token; tr -d "\r\n" > $f; ' +
  'ask() { curl -s -m 30 -o /dev/null -w "%{http_code}" -H "Sprites-Api-Version: 2026-12-01" -H "Authorization: Bearer $(cat $f)" https://api.sprites.dev/v1/sprites$1; }; ' +
  'if [ "$(ask)" != 200 ]; then echo "Fly.io refused that token. Nothing was kept."; rm $f; exit 1; fi; ' +
  'if [ "$(ask /' + $Sprite + ')" = 200 ]; then echo "That token is not limited to fc- Sprites, so it was not kept. Set the name prefix fc- and make another."; rm $f; exit 1; fi; ' +
  'echo "Saved. It can only manage Sprites whose names start with fc-."'
# Sent encoded, so no quoting is lost on the way.
$encoded = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($save))
$token | & $fly sprites exec -o $Org -s $Sprite --stdin -- bash -c "bash <(echo $encoded | base64 -d)"
