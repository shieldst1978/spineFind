# Deploys the current git HEAD of SpineFind: waits for its GHCR image, switches the app to it, waits until healthy.
$az = 'C:\Program Files (x86)\Microsoft SDKs\Azure\CLI2\python.exe'
Set-Location (Resolve-Path "$PSScriptRoot\..\..")
$sha = git rev-parse HEAD
$image = "ghcr.io/shieldst1978/spinefind:$sha"

# The package is public, so check for the image anonymously (as Azure now pulls it: no token to expire).
$ready = $false
for ($i = 0; $i -lt 40 -and -not $ready; $i++) {
  try {
    $bearer = (Invoke-RestMethod "https://ghcr.io/token?scope=repository:shieldst1978/spinefind:pull&service=ghcr.io").token
    $r = Invoke-WebRequest "https://ghcr.io/v2/shieldst1978/spinefind/manifests/$sha" -Method Head -UseBasicParsing -SkipHttpErrorCheck `
      -Headers @{ Authorization = "Bearer $bearer"; Accept = 'application/vnd.oci.image.index.v1+json,application/vnd.docker.distribution.manifest.v2+json' }
    if ($r.StatusCode -eq 200) { $ready = $true; break }
  } catch {}
  Start-Sleep 15
}
if (-not $ready) { "Image $image not found after 10 minutes; check GitHub Actions."; exit 1 }
"image ready: $image"

& $az -IBm azure.cli containerapp update --name spinefind --resource-group SpineFind --image $image --only-show-errors --output none
$rev = & $az -IBm azure.cli containerapp show --name spinefind --resource-group SpineFind --query properties.latestRevisionName -o tsv
for ($i = 0; $i -lt 30; $i++) {
  $health = & $az -IBm azure.cli containerapp revision show --name spinefind --resource-group SpineFind --revision $rev --query properties.healthState -o tsv
  if ($health -in 'Healthy', 'Unhealthy') { break }
  Start-Sleep 10
}
"revision $rev : $health"
# "Healthy" can be reported while the app container is still failing to start (2026-12-29: image pull refused),
# so also check the site answers: the app icon needs no sign-in.
$up = $false
for ($i = 0; $i -lt 12 -and -not $up; $i++) {
  try { $up = (Invoke-WebRequest 'https://tim-shields.com/spinefind/icon.svg' -UseBasicParsing -TimeoutSec 20).StatusCode -eq 200 } catch { Start-Sleep 10 }
}
if ($up) { 'site answering: yes' } else { 'site answering: NO - check: az containerapp logs show --type system --format json' }
& $az -IBm azure.cli containerapp revision list --name spinefind --resource-group SpineFind --query "[?properties.active].{name:name, health:properties.healthState, traffic:properties.trafficWeight}" -o table
& $az -IBm azure.cli containerapp show --name spinefind --resource-group SpineFind --query "properties.template.scale.rules[].name" -o tsv
