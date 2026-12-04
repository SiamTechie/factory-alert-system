<#
.SYNOPSIS
    Configures a Windows Factory PC to always launch Factory Alert System
    with permanent Sound/Autoplay enabled and zero background timer throttling.
.NOTES
    Run PowerShell as Administrator:
    powershell -ExecutionPolicy Bypass -File .\setup-factory-pc.ps1
#>

$ErrorActionPreference = 'Stop'

$TargetUrl  = 'https://siamtechie.github.io/factory-alert-system/'
$AllowHost1 = 'https://siamtechie.github.io'
$AllowHost2 = '[*.]github.io'
$ProfileDir = 'C:\FactoryAlert\BrowserProfile'

# 1. Check Administrator privilege (required for HKLM Policies)
$IsAdmin = ([Security.Principal.WindowsPrincipal] [Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
    [Security.Principal.WindowsBuiltInRole]::Administrator
)

# 2. Detect Browser (Prefer Brave to avoid Chrome/Edge cache-cleaner scripts, fallback to Edge/Chrome)
$BrowserCandidates = @(
    @{ Name = 'Brave';  Exe = "$env:ProgramFiles\BraveSoftware\Brave-Browser\Application\brave.exe";       Policy = 'SOFTWARE\Policies\BraveSoftware\Brave' },
    @{ Name = 'Brave';  Exe = "${env:ProgramFiles(x86)}\BraveSoftware\Brave-Browser\Application\brave.exe"; Policy = 'SOFTWARE\Policies\BraveSoftware\Brave' },
    @{ Name = 'Brave';  Exe = "$env:LOCALAPPDATA\BraveSoftware\Brave-Browser\Application\brave.exe";        Policy = 'SOFTWARE\Policies\BraveSoftware\Brave' },
    @{ Name = 'Edge';   Exe = "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe";             Policy = 'SOFTWARE\Policies\Microsoft\Edge' },
    @{ Name = 'Edge';   Exe = "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe";                    Policy = 'SOFTWARE\Policies\Microsoft\Edge' },
    @{ Name = 'Chrome'; Exe = "$env:ProgramFiles\Google\Chrome\Application\chrome.exe";                     Policy = 'SOFTWARE\Policies\Google\Chrome' }
)

$Selected = $BrowserCandidates | Where-Object { Test-Path $_.Exe } | Select-Object -First 1
if (-not $Selected) {
    throw 'No supported Chromium browser (Brave, Edge, Chrome) found on this PC.'
}

Write-Host "[1/4] Selected Browser: $($Selected.Name) ($($Selected.Exe))" -ForegroundColor Cyan

# 3. Apply Browser Registry Policies (Autoplay + Startup URL + Disable Timer Throttling)
function Set-BrowserPolicyHive {
    param([string]$RootHive, [string]$SubPath)
    $BaseKey = "$RootHive\$SubPath"
    if (-not (Test-Path $BaseKey)) {
        New-Item -Path $BaseKey -Force | Out-Null
    }

    # Allow Autoplay & Sound without user gesture
    Set-ItemProperty -Path $BaseKey -Name 'AutoplayAllowed' -Type DWord -Value 1
    # Prevent 24/7 background tab timer throttling
    Set-ItemProperty -Path $BaseKey -Name 'IntensiveWakeUpThrottlingEnabled' -Type DWord -Value 0
    # Always open the target URL on browser startup (4 = Open a list of URLs)
    Set-ItemProperty -Path $BaseKey -Name 'RestoreOnStartup' -Type DWord -Value 4
    Set-ItemProperty -Path $BaseKey -Name 'HomepageLocation' -Type String -Value $TargetUrl

    $AllowKey = "$BaseKey\AutoplayAllowlist"
    if (-not (Test-Path $AllowKey)) { New-Item -Path $AllowKey -Force | Out-Null }
    Set-ItemProperty -Path $AllowKey -Name '1' -Type String -Value $AllowHost1
    Set-ItemProperty -Path $AllowKey -Name '2' -Type String -Value $AllowHost2

    $StartupKey = "$BaseKey\RestoreOnStartupURLs"
    if (-not (Test-Path $StartupKey)) { New-Item -Path $StartupKey -Force | Out-Null }
    Set-ItemProperty -Path $StartupKey -Name '1' -Type String -Value $TargetUrl
}

Set-BrowserPolicyHive -RootHive 'HKCU:' -SubPath $Selected.Policy
if ($IsAdmin) {
    Set-BrowserPolicyHive -RootHive 'HKLM:' -SubPath $Selected.Policy
    Write-Host '[2/4] Applied HKLM + HKCU Browser Policies (AutoplayAllowed=1, StartupURL set).' -ForegroundColor Green
} else {
    Write-Host '[2/4] Applied HKCU Browser Policies (Run as Administrator recommended for HKLM).' -ForegroundColor Yellow
}

# 4. Create Isolated Profile Folder + Startup & Desktop Shortcuts with Autoplay CLI Flags
if (-not (Test-Path $ProfileDir)) {
    New-Item -ItemType Directory -Path $ProfileDir -Force | Out-Null
}

$BrowserArgs = @(
    "--user-data-dir=`"$ProfileDir`"",
    '--autoplay-policy=no-user-gesture-required',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-features=CalculateNativeWinOcclusion',
    '--new-window',
    "`"$TargetUrl`""
) -join ' '

$WshShell = New-Object -ComObject WScript.Shell
$StartupFolder = [Environment]::GetFolderPath('Startup')
$DesktopFolder = [Environment]::GetFolderPath('Desktop')

foreach ($Folder in @($StartupFolder, $DesktopFolder)) {
    $ShortcutPath = Join-Path $Folder 'Factory Alert System.lnk'
    $Shortcut = $WshShell.CreateShortcut($ShortcutPath)
    $Shortcut.TargetPath = $Selected.Exe
    $Shortcut.Arguments = $BrowserArgs
    $Shortcut.WorkingDirectory = Split-Path $Selected.Exe -Parent
    $Shortcut.WindowStyle = 3 # Maximized
    $Shortcut.Description = 'Factory Break Time Alert System (24/7 Auto-Sound)'
    $Shortcut.Save()
}

Write-Host "[3/4] Created Startup & Desktop shortcuts -> $StartupFolder\Factory Alert System.lnk" -ForegroundColor Green

# 5. Disable Windows AC Sleep so PC clock never freezes overnight (Monitor turn-off stays untouched)
powercfg /change standby-timeout-ac 0 | Out-Null
Write-Host '[4/4] Disabled Windows AC Sleep (standby-timeout-ac = 0).' -ForegroundColor Green

# Launch immediately so operator can verify
Start-Process -FilePath $Selected.Exe -ArgumentList $BrowserArgs
Write-Host "Done! Launched $TargetUrl with permanent sound enabled." -ForegroundColor Cyan
