#requires -Version 5.1
<#
  Zeigt Windows-Benachrichtigungen für neue Musikwünsche und neue Platz-1-Songs.
  Start über start-notifications.cmd. Beenden: Fenster schließen.
#>

[CmdletBinding()]
param(
    [string]$Server = "http://192.168.1.50:3000",
    [string]$Token = "",
    [int]$IntervalSeconds = 8
)

$ErrorActionPreference = "Stop"

$logFile = Join-Path $env:TEMP "wish-tunes-notifications.log"

function Write-Log {
    param([string]$Message)
    $line = "{0}  {1}" -f (Get-Date -Format "yyyy-MM-dd HH:mm:ss"), $Message
    try {
        Add-Content -Path $logFile -Value $line -Encoding UTF8
    } catch {
        # Logging darf die Benachrichtigungen nicht stoppen.
    }
}

[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null

# Windows has no app identity for this script, so reuse the PowerShell entry.
$AppId = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe'

function Show-Notification {
    param([string]$Title, [string]$Message)

    $safeTitle = [System.Security.SecurityElement]::Escape($Title)
    $safeMessage = [System.Security.SecurityElement]::Escape($Message)
    $xmlText = @"
<toast>
  <visual>
    <binding template="ToastGeneric">
      <text>$safeTitle</text>
      <text>$safeMessage</text>
    </binding>
  </visual>
  <audio src="ms-winsoundevent:Notification.Default" />
</toast>
"@

    $xml = New-Object Windows.Data.Xml.Dom.XmlDocument
    $xml.LoadXml($xmlText)
    $toast = New-Object Windows.UI.Notifications.ToastNotification $xml
    [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($AppId).Show($toast)
}

if ([string]::IsNullOrWhiteSpace($Token) -or $Token -like "HIER-*") {
    Write-Host "Bitte zuerst Server und Token in start-notifications.cmd eintragen." -ForegroundColor Yellow
    Write-Log "Start abgebrochen: Token fehlt."
    exit 1
}

$base = $Server.TrimEnd('/')
$tokenParameter = [uri]::EscapeDataString($Token)

# Start at the current event so that old wishes do not pop up again.
$lastId = -1
$lastError = ""

Write-Host "wish-tunes: Benachrichtigungen an $base" -ForegroundColor Green
Write-Host "Log: $logFile"
Write-Host "Beenden: Fenster schließen."

while ($true) {
    try {
        $url = "$base/api/notifications?token=$tokenParameter&after=$([int]$lastId)"
        $response = Invoke-RestMethod -Uri $url -Method Get -TimeoutSec 15

        if ($lastId -lt 0) {
            $lastId = [int]$response.latest
            Write-Log "Verbunden. Starte bei Ereignis $lastId."
            Show-Notification "Musikwünsche aktiv" "Neue Wünsche erscheinen hier als Windows-Benachrichtigung."
        }
        else {
            foreach ($event in $response.events) {
                Show-Notification $event.title $event.message
                Write-Log ("Meldung: {0} – {1}" -f $event.title, $event.message)
            }
            $lastId = [int]$response.latest
        }
        $lastError = ""
    }
    catch {
        $message = $_.Exception.Message
        if ($message -ne $lastError) {
            Write-Log ("Fehler: " + $message)
            $lastError = $message
        }
    }

    Start-Sleep -Seconds $IntervalSeconds
}
