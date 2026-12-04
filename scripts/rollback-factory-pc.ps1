<#
.SYNOPSIS
    Rollback script to remove Factory Alert System Startup/Desktop shortcuts and Browser Registry Policies.
#>

$ErrorActionPreference = 'SilentlyContinue'

$PolicyPaths = @(
    'HKCU:\SOFTWARE\Policies\BraveSoftware\Brave',
    'HKLM:\SOFTWARE\Policies\BraveSoftware\Brave',
    'HKCU:\SOFTWARE\Policies\Microsoft\Edge',
    'HKLM:\SOFTWARE\Policies\Microsoft\Edge',
    'HKCU:\SOFTWARE\Policies\Google\Chrome',
    'HKLM:\SOFTWARE\Policies\Google\Chrome'
)

foreach ($Path in $PolicyPaths) {
    if (Test-Path $Path) {
        Remove-ItemProperty -Path $Path -Name 'AutoplayAllowed','IntensiveWakeUpThrottlingEnabled','RestoreOnStartup','HomepageLocation' -ErrorAction SilentlyContinue
        Remove-Item -Path "$Path\AutoplayAllowlist" -Recurse -Force -ErrorAction SilentlyContinue
        Remove-Item -Path "$Path\RestoreOnStartupURLs" -Recurse -Force -ErrorAction SilentlyContinue
    }
}

foreach ($Folder in @([Environment]::GetFolderPath('Startup'), [Environment]::GetFolderPath('Desktop'))) {
    $ShortcutPath = Join-Path $Folder 'Factory Alert System.lnk'
    if (Test-Path $ShortcutPath) {
        Remove-Item $ShortcutPath -Force
    }
}

Write-Host 'Rollback completed: Removed Startup/Desktop shortcuts and Browser Autoplay/Startup policies.' -ForegroundColor Yellow
