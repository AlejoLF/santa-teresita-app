<#
.SYNOPSIS
  Diagnostico del bot de pedidos de la encargada (Telegram -> n8n -> GitHub).

.DESCRIPTION
  Para cuando el bot "no contesta" y n8n no muestra errores. Sin tocar nada de
  la configuracion:
    1. Muestra a que bot apunta el token instalado y la lista de IDs permitidos
       (los IDs no son secretos; los tokens NO se imprimen).
    2. Mira si el bot tiene un webhook puesto (con webhook, getUpdates no recibe nada).
    3. FRENA n8n un momento, te pide que le mandes un mensaje al bot y muestra
       QUIEN lo mando (tu ID de Telegram) y si esta en la lista.
    4. Vuelve a arrancar n8n. El mensaje de prueba queda sin leer: n8n lo
       procesa apenas arranca (asi que si estabas en la lista, te contesta).

  Correr en PowerShell como Administrador:
    cd C:\sta\santa-teresita-app\tools\n8n
    .\diag-pedidos.ps1
#>
param([string]$N8nDir = 'C:\sta\n8n', [int]$Espera = 90)

# ASCII PURO A PROPOSITO (Windows PowerShell 5.1 lee los .ps1 como CP1252).
$ErrorActionPreference = 'Stop'
function Paso($n, $txt) { Write-Host "`n[$n] $txt" -ForegroundColor Cyan }
function Ok($txt)       { Write-Host "    OK  $txt" -ForegroundColor Green }
function Aviso($txt)    { Write-Host "    !   $txt" -ForegroundColor Yellow }
function Nativo([scriptblock]$Bloque) {
  $previo = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try { & $Bloque 2>&1 } finally { $ErrorActionPreference = $previo }
}

# -- 1. Configuracion instalada ----------------------------------------
Paso 1 'Configuracion instalada'
$pedidosEnv = Join-Path $N8nDir 'pedidos.env'
if (-not (Test-Path $pedidosEnv)) { throw "No existe $pedidosEnv. Corre primero setup-pedidos.ps1." }
$cfg = @{}
foreach ($l in Get-Content $pedidosEnv) {
  if ($l -match '^\s*([^#=]+)=(.*)$') { $cfg[$Matches[1].Trim()] = $Matches[2].Trim() }
}
$token = [string]$cfg['PEDIDOS_BOT_TOKEN']
if (-not $token) { throw 'pedidos.env no tiene PEDIDOS_BOT_TOKEN.' }
$permitidos = @(([string]$cfg['PEDIDOS_ALLOWED_IDS']) -split '[,\s]+' | Where-Object { $_ })
Write-Host ("    IDs permitidos : " + ($(if ($permitidos.Count) { $permitidos -join ', ' } else { '(VACIA: no acepta a nadie)' })))
Write-Host ("    Chat de Alejo  : " + ($(if ($cfg['PEDIDOS_CHAT_ALEJO']) { $cfg['PEDIDOS_CHAT_ALEJO'] } else { '(sin cargar: no te llegan avisos)' })))
Write-Host ("    Disparo Claude : " + ($(if ($cfg['PEDIDOS_CLAUDE_FIRE_URL'] -and $cfg['PEDIDOS_CLAUDE_TOKEN']) { 'configurado' } else { 'NO configurado' })))
Write-Host ("    Disparo dudas  : " + ($(if ($cfg['PEDIDOS_DUDAS_FIRE_URL'] -and $cfg['PEDIDOS_DUDAS_TOKEN']) { 'configurado' } else { 'NO configurado' })))

$entorno = (Nativo { & nssm get n8n AppEnvironmentExtra }) -join ' '
if ($entorno -match 'PEDIDOS_BOT_TOKEN') { Ok 'El servicio n8n tiene las variables del bot' }
else { Aviso 'El servicio n8n NO tiene las variables del bot: volve a correr setup-pedidos.ps1' }

$api = "https://api.telegram.org/bot$token"
try {
  $me = Invoke-RestMethod -Uri "$api/getMe" -TimeoutSec 10
  Ok "El token es del bot @$($me.result.username) ($($me.result.first_name))"
  Write-Host '        -> tiene que ser el MISMO bot al que le estas escribiendo.' -ForegroundColor Gray
} catch { throw 'Telegram rechazo el token instalado. Genera uno con @BotFather y corre setup-pedidos.ps1 -BotToken ...' }

# -- 2. Webhook ---------------------------------------------------------
Paso 2 'Webhook del bot'
$wh = (Invoke-RestMethod -Uri "$api/getWebhookInfo" -TimeoutSec 10).result
if ($wh.url) {
  Aviso "El bot tiene un webhook puesto ($($wh.url)): asi n8n no recibe nada."
  Write-Host '        Para sacarlo: Invoke-RestMethod "https://api.telegram.org/bot<TOKEN>/deleteWebhook"' -ForegroundColor Gray
} else { Ok 'Sin webhook (bien: n8n lee por getUpdates)' }

# -- 3. Mensaje de prueba con n8n frenado ------------------------------
Paso 3 'Mensaje de prueba'
Write-Host '    Freno n8n un momento para que no se lleve el mensaje...' -ForegroundColor Gray
Nativo { & nssm stop n8n } | Out-Null
Start-Sleep -Seconds 3
try {
  # Lo que ya estaba pendiente se ignora (sin confirmarlo: n8n lo va a leer igual).
  $previos = (Invoke-RestMethod -Uri "$api/getUpdates?timeout=0" -TimeoutSec 15).result
  $desde = 0
  if ($previos.Count) { $desde = ($previos | ForEach-Object { $_.update_id } | Measure-Object -Maximum).Maximum + 1 }

  Write-Host ''
  Write-Host "    >>> MANDALE AHORA un mensaje cualquiera al bot @$($me.result.username) (tenes $Espera segundos) <<<" -ForegroundColor Magenta
  $fin = (Get-Date).AddSeconds($Espera)
  $vistos = @()
  while ((Get-Date) -lt $fin -and -not $vistos.Count) {
    $r = (Invoke-RestMethod -Uri "$api/getUpdates?offset=$desde&timeout=10" -TimeoutSec 25).result
    $vistos = @($r | Where-Object { $_.message })
  }
  if (-not $vistos.Count) {
    Aviso "No llego ningun mensaje en $Espera segundos."
    Write-Host '        Le estas escribiendo a otro bot que el de arriba, o algo mas esta leyendo' -ForegroundColor Gray
    Write-Host '        los mensajes de este bot (otro programa / otra PC con el mismo token).' -ForegroundColor Gray
  }
  foreach ($u in $vistos) {
    $de = $u.message.from
    $id = [string]$de.id
    $quien = "$($de.first_name) $(if ($de.username) { '@' + $de.username })".Trim()
    if ($permitidos -contains $id) { Ok "Llego de $quien, ID ${id}: ESTA en la lista." }
    else {
      Aviso "Llego de $quien, ID ${id}: NO esta en la lista -> por eso el bot no contesta."
      $nueva = (@($permitidos) + $id | Select-Object -Unique) -join ','
      Write-Host "        Arreglo: .\setup-pedidos.ps1 -AllowedIds '$nueva'" -ForegroundColor Gray
      if (-not $cfg['PEDIDOS_CHAT_ALEJO']) {
        Write-Host "        (si este sos vos, sumale -ChatAlejo '$id' para recibir los avisos)" -ForegroundColor Gray
      }
    }
  }
} finally {
  # -- 4. n8n de vuelta -------------------------------------------------
  Paso 4 'Arrancando n8n de nuevo'
  Nativo { & nssm start n8n } | Out-Null
  Ok 'n8n arrancado (tarda ~1 minuto en volver a leer el bot)'
}
