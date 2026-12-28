<#
.SYNOPSIS
  Instala en el n8n de S1 el bot de PEDIDOS de la encargada (Telegram ->
  Whisper -> issue en santa-teresita-pedidos -> Claude Code).

.DESCRIPTION
  Requiere que n8n ya este instalado con setup-n8n.ps1 (el bot de facturas).
  Hace, en orden:
    1. Verifica que el servicio n8n exista y que el bot sea OTRO que el de facturas.
    2. Escribe pedidos.env (solo Administradores y SYSTEM).
    3. Suma pedidos.env al entorno del servicio (sin tocar n8n.env).
    4. Importa y publica el workflow (id staPedidosEnc01).
    5. Reinicia n8n y espera a que responda.
    6. Valida los 3 tokens contra Telegram, OpenAI y GitHub.

  IDEMPOTENTE: se puede volver a correr (por ejemplo, para cambiar un token).
  Ver workflows/pedidos-encargada.md.

.PARAMETER BotToken
  Token del bot NUEVO de @BotFather. NO el de facturas: dos workflows poleando
  el mismo bot se pisan (Telegram corta uno con 409).

.PARAMETER AllowedIds
  Quienes pueden mandar pedidos, separados por coma: ID numerico o @usuario.
  Preferir el numerico (lo da @userinfobot).

.PARAMETER OpenAiKey
  API key de OpenAI (sk-...), para pasar los audios a texto con Whisper.

.PARAMETER GitHubToken
  Token "fine-grained" de GitHub con acceso SOLO al repo santa-teresita-pedidos
  y permisos Issues (Read and write) + Contents (Read and write).

.PARAMETER ChatAlejo
  (Opcional) ID numerico del chat de Alejo con el bot, para los avisos ROJOS.
  Alejo tiene que haberle escrito /start al bot antes.

.PARAMETER ClaudeFireUrl
  (Opcional) La "Fire URL" del API trigger de la tarea "Revisar pedidos de la
  encargada" (claude.ai/code/routines -> Edit -> Trigger -> API). Con esto la
  revision arranca apenas ella deja de mandar mensajes, en vez de cada hora.

.PARAMETER ClaudeToken
  (Opcional) El token de ese API trigger (Generate token). Se muestra UNA vez.

.PARAMETER DudasFireUrl
  (Opcional) Lo mismo, pero de la tarea "Responder dudas de la encargada" (el
  canal /duda del bot). Sin esto las dudas se contestan solo en la pasada por
  horario. Ver workflows/dudas-encargada.md.

.PARAMETER DudasToken
  (Opcional) El token del API trigger de esa tarea de dudas.

.EXAMPLE
  .\setup-pedidos.ps1 -BotToken '123:ABC' -AllowedIds '111,222' `
                      -OpenAiKey 'sk-...' -GitHubToken 'github_pat_...' -ChatAlejo '222'
#>
[CmdletBinding()]
param(
  # Ninguno es obligatorio si ya hay un pedidos.env: lo que no pases se toma de
  # ahi. Asi se puede cambiar UN valor (por ejemplo el token del API trigger)
  # sin volver a tipear todos los demas.
  [string]$BotToken    = '',
  [string]$AllowedIds  = '',
  [string]$OpenAiKey   = '',
  [string]$GitHubToken = '',
  [string]$ChatAlejo   = '',
  [string]$ClaudeFireUrl = '',
  [string]$ClaudeToken   = '',
  [string]$DudasFireUrl  = '',
  [string]$DudasToken    = '',
  [string]$Repo      = 'AlejoLF/santa-teresita-pedidos',
  [string]$N8nDir    = 'C:\sta\n8n'
)

# ASCII PURO A PROPOSITO: Windows PowerShell 5.1 lee los .ps1 como CP1252 (ver
# la nota en setup-n8n.ps1).
$ErrorActionPreference = 'Stop'
function Paso($n, $txt) { Write-Host "`n[$n] $txt" -ForegroundColor Cyan }
function Ok($txt)       { Write-Host "    OK  $txt" -ForegroundColor Green }
function Aviso($txt)    { Write-Host "    !   $txt" -ForegroundColor Yellow }
function Nativo([scriptblock]$Bloque) {
  $previo = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try { & $Bloque 2>&1 } finally { $ErrorActionPreference = $previo }
}
function Esperar-N8n([int]$Segundos = 120) {
  $fin = (Get-Date).AddSeconds($Segundos)
  while ((Get-Date) -lt $fin) {
    try {
      Invoke-WebRequest -Uri 'http://127.0.0.1:5678/healthz' -TimeoutSec 5 -UseBasicParsing | Out-Null
      return $true
    } catch { Start-Sleep -Seconds 3 }
  }
  return $false
}

# -- 1. Prerequisitos ---------------------------------------------------
Paso 1 'Verificando prerequisitos'
$envFile = Join-Path $N8nDir 'n8n.env'
$pedidosEnv = Join-Path $N8nDir 'pedidos.env'

# Valores ya instalados: lo que no se pase por parametro se conserva.
$previo = @{}
if (Test-Path $pedidosEnv) {
  foreach ($l in Get-Content $pedidosEnv) {
    if ($l -match '^\s*([^#=]+)=(.*)$') { $previo[$Matches[1].Trim()] = $Matches[2].Trim() }
  }
}
function Valor($param, $clave) { if ($param) { return $param } else { return [string]$previo[$clave] } }
$BotToken      = Valor $BotToken      'PEDIDOS_BOT_TOKEN'
$AllowedIds    = Valor $AllowedIds    'PEDIDOS_ALLOWED_IDS'
$OpenAiKey     = Valor $OpenAiKey     'OPENAI_API_KEY'
$GitHubToken   = Valor $GitHubToken   'PEDIDOS_GITHUB_TOKEN'
$ChatAlejo     = Valor $ChatAlejo     'PEDIDOS_CHAT_ALEJO'
$ClaudeFireUrl = Valor $ClaudeFireUrl 'PEDIDOS_CLAUDE_FIRE_URL'
$ClaudeToken   = Valor $ClaudeToken   'PEDIDOS_CLAUDE_TOKEN'
$DudasFireUrl  = Valor $DudasFireUrl  'PEDIDOS_DUDAS_FIRE_URL'
$DudasToken    = Valor $DudasToken    'PEDIDOS_DUDAS_TOKEN'
foreach ($par in @(@('BotToken', $BotToken), @('AllowedIds', $AllowedIds), @('OpenAiKey', $OpenAiKey), @('GitHubToken', $GitHubToken))) {
  if (-not $par[1]) { throw "Falta -$($par[0]) (y no hay un valor anterior en $pedidosEnv)." }
}
if ($ClaudeFireUrl -and $ClaudeFireUrl -notmatch '^https://api\.anthropic\.com/v1/claude_code/routines/trig_[A-Za-z0-9]+/fire$') {
  throw "-ClaudeFireUrl no tiene la forma esperada (https://api.anthropic.com/v1/claude_code/routines/trig_.../fire). Copiala del panel del API trigger."
}
if ($DudasFireUrl -and $DudasFireUrl -notmatch '^https://api\.anthropic\.com/v1/claude_code/routines/trig_[A-Za-z0-9]+/fire$') {
  throw "-DudasFireUrl no tiene la forma esperada (https://api.anthropic.com/v1/claude_code/routines/trig_.../fire). Copiala del panel del API trigger de la tarea de dudas."
}
if ([bool]$DudasFireUrl -ne [bool]$DudasToken) {
  throw 'Para el disparo de las dudas hacen falta los DOS: -DudasFireUrl y -DudasToken.'
}
if ($DudasFireUrl -and $DudasFireUrl -eq $ClaudeFireUrl) {
  throw '-DudasFireUrl es la MISMA que la de pedidos: tiene que ser la de la tarea "Responder dudas de la encargada".'
}
if ([bool]$ClaudeFireUrl -ne [bool]$ClaudeToken) {
  throw 'Para el disparo inmediato hacen falta los DOS: -ClaudeFireUrl y -ClaudeToken.'
}
if (-not (Get-Service -Name n8n -ErrorAction SilentlyContinue) -or -not (Test-Path $envFile)) {
  throw 'n8n no esta instalado en S1. Corre primero setup-n8n.ps1 (el del bot de facturas).'
}
Ok 'Servicio n8n presente'

$tokenFacturas = (Get-Content $envFile | Where-Object { $_ -match '^TELEGRAM_BOT_TOKEN=' }) -replace '^TELEGRAM_BOT_TOKEN=', ''
if ($tokenFacturas -and $tokenFacturas.Trim() -eq $BotToken.Trim()) {
  throw 'Ese es el token del bot de FACTURAS. Crea un bot nuevo con @BotFather (/newbot) y usa ese.'
}
Ok 'El bot es distinto al de facturas'

# -- 2. Entorno ---------------------------------------------------------
Paso 2 'Escribiendo pedidos.env'
@"
PEDIDOS_BOT_TOKEN=$BotToken
PEDIDOS_ALLOWED_IDS=$AllowedIds
PEDIDOS_GITHUB_TOKEN=$GitHubToken
PEDIDOS_REPO=$Repo
PEDIDOS_CHAT_ALEJO=$ChatAlejo
PEDIDOS_CLAUDE_FIRE_URL=$ClaudeFireUrl
PEDIDOS_CLAUDE_TOKEN=$ClaudeToken
PEDIDOS_DUDAS_FIRE_URL=$DudasFireUrl
PEDIDOS_DUDAS_TOKEN=$DudasToken
OPENAI_API_KEY=$OpenAiKey
"@ | Set-Content -Path $pedidosEnv -Encoding ascii

# Solo Administradores (S-1-5-32-544) y SYSTEM (S-1-5-18), por SID: los nombres
# cambian con el idioma de Windows.
$acl = Get-Acl $pedidosEnv
$acl.SetAccessRuleProtection($true, $false)
foreach ($sid in @('S-1-5-32-544', 'S-1-5-18')) {
  $id = New-Object System.Security.Principal.SecurityIdentifier($sid)
  $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($id, 'FullControl', 'Allow')))
}
Set-Acl -Path $pedidosEnv -AclObject $acl
Ok "Entorno en $pedidosEnv (solo Administradores y SYSTEM)"

# -- 3. Entorno del servicio -------------------------------------------
Paso 3 'Sumando el entorno al servicio n8n'
# El bot de pedidos necesita 'https' en el sandbox de los Code nodes: el audio
# y las fotos se mandan con el modulo https de Node, porque this.helpers.httpRequest
# serializa el Buffer como JSON al salir del task runner y Whisper respondia 400.
# Se suma a lo que ya tenga n8n.env (crypto, del bot de facturas) sin pisarlo.
$builtin = @('crypto', 'https')
$base = foreach ($l in Get-Content $envFile) {
  if ($l -match '^\s*NODE_FUNCTION_ALLOW_BUILTIN=(.*)$') {
    $builtin += @($Matches[1] -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ })
  } else { $l }
}
$builtin = @($builtin | Select-Object -Unique)
$entorno = @($base) + @("NODE_FUNCTION_ALLOW_BUILTIN=$($builtin -join ',')") + @(Get-Content $pedidosEnv)
& nssm set n8n AppEnvironmentExtra $entorno | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Fallo nssm set AppEnvironmentExtra' }
Ok "Servicio con n8n.env + pedidos.env (modulos permitidos: $($builtin -join ', '))"

# -- 4. Workflow --------------------------------------------------------
Paso 4 'Importando el workflow'
$aqui = Split-Path -Parent $MyInvocation.MyCommand.Path
$wf   = Join-Path $aqui 'workflow-pedidos.json'
if (-not (Test-Path $wf)) { throw "No encuentro $wf" }
foreach ($linea in $entorno) {
  if ($linea -match '^\s*([^#=]+)=(.*)$') {
    [Environment]::SetEnvironmentVariable($Matches[1].Trim(), $Matches[2].Trim(), 'Process')
  }
}
& n8n import:workflow --input="$wf"
if ($LASTEXITCODE -ne 0) { throw 'Fallo import:workflow' }
Ok 'Workflow importado'
$salidaPub = (Nativo { & n8n publish:workflow --id=staPedidosEnc01 } | Out-String)
if ($salidaPub.Trim()) { Write-Host $salidaPub.Trim() }
if ($LASTEXITCODE -ne 0 -or $salidaPub -match 'no longer supported|is deprecated|not found') {
  Aviso 'No quedo activo por CLI. Activalo a mano: http://localhost:5678 -> workflow "Pedidos de la encargada" -> switch Active.'
} else {
  Ok 'Workflow activo'
}

# -- 5. Reinicio --------------------------------------------------------
Paso 5 'Reiniciando n8n'
Nativo { & nssm restart n8n } | Out-Null
Write-Host '    ... esperando a que n8n levante (puede tardar un minuto)' -ForegroundColor Gray
if (Esperar-N8n 120) { Ok 'n8n responde' } else { Aviso "n8n no respondio en 2 minutos. Mira $N8nDir\n8n.err.log" }

# -- 6. Validacion de tokens -------------------------------------------
Paso 6 'Validando tokens'
try {
  $me = Invoke-RestMethod -Uri "https://api.telegram.org/bot$BotToken/getMe" -TimeoutSec 10
  Ok "Bot de Telegram: @$($me.result.username)"
  # El menu de comandos (el boton "/" del chat): los dos canales a mano.
  $comandos = @{ commands = @(
    @{ command = 'pedido'; description = 'Pedir un cambio o avisar que algo no anda' },
    @{ command = 'duda';   description = 'Preguntar como se usa algo del programa' },
    @{ command = 'nuevo';  description = 'Arrancar de cero (no sumar a lo anterior)' },
    @{ command = 'ayuda';  description = 'Como funciona el bot' }
  ) } | ConvertTo-Json -Depth 4
  try {
    Invoke-RestMethod -Method Post -Uri "https://api.telegram.org/bot$BotToken/setMyCommands" -TimeoutSec 10 `
      -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($comandos)) | Out-Null
    Ok 'Menu del bot: /pedido /duda /nuevo /ayuda'
  } catch { Aviso 'No pude cargar el menu de comandos del bot (no es grave: los comandos andan igual).' }
} catch { Aviso 'El token del bot NO valido (Telegram lo rechazo). Genera uno nuevo con @BotFather.' }

try {
  Invoke-RestMethod -Uri 'https://api.openai.com/v1/models/whisper-1' -TimeoutSec 15 `
    -Headers @{ Authorization = "Bearer $OpenAiKey" } | Out-Null
  Ok 'API key de OpenAI valida (Whisper disponible)'
} catch { Aviso 'La API key de OpenAI NO valido. Revisala en https://platform.openai.com/api-keys (y que la cuenta tenga saldo).' }

$ghHeaders = @{ Authorization = "Bearer $GitHubToken"; Accept = 'application/vnd.github+json'; 'User-Agent' = 'sta-pedidos-setup' }
try {
  $r = Invoke-RestMethod -Uri "https://api.github.com/repos/$Repo" -TimeoutSec 15 -Headers $ghHeaders
  if ($r.private) { Ok "Repo $Repo accesible (privado)" }
  else { Aviso "El repo $Repo es PUBLICO: los pedidos quedarian a la vista de cualquiera. Hacelo privado." }
  foreach ($et in @('nuevo', 'duda', 'por-responder')) {
    try { Invoke-RestMethod -Uri "https://api.github.com/repos/$Repo/labels/$et" -TimeoutSec 15 -Headers $ghHeaders | Out-Null }
    catch { throw "falta la etiqueta '$et'" }
  }
  Ok 'Etiquetas de pedidos y dudas presentes'
} catch {
  Aviso "El token de GitHub no llega a $Repo ($($_.Exception.Message)). Tiene que ser fine-grained, con ese repo y permisos Issues + Contents en Read and write."
}

if ($ClaudeFireUrl) {
  # No se prueba disparando: cada disparo abre una sesion de Claude de verdad.
  Ok 'Disparo inmediato configurado: la revision arranca ~1 minuto despues del ultimo mensaje'
} else {
  Aviso 'Sin -ClaudeFireUrl/-ClaudeToken: los pedidos se revisan solo en la pasada de cada hora.'
}
if ($DudasFireUrl) {
  Ok 'Dudas con disparo inmediato: se contestan ~20 segundos despues del ultimo mensaje'
} else {
  Aviso 'Sin -DudasFireUrl/-DudasToken: las dudas se contestan solo en la pasada por horario.'
}

Write-Host "`n=== Listo ===" -ForegroundColor Green
Write-Host @"
  PROBALO: desde una cuenta de -AllowedIds, mandale /start al bot y despues
  un audio corto. En menos de un minuto tiene que contestar "Anotado, es el
  pedido #N" y aparecer el issue en https://github.com/$Repo/issues

  Si no contesta: Panel de n8n (http://localhost:5678) -> Executions. Un
  mensaje de alguien fuera de la lista queda en el log con su ID.
"@ -ForegroundColor Gray
