param([Parameter(Mandatory)][string]$InstallDirectory)

$ErrorActionPreference = 'Stop'
$desktop = [Environment]::GetFolderPath('Desktop')
$programs = [Environment]::GetFolderPath('Programs')
$icon = Join-Path $InstallDirectory 'resources\narrow-signal.ico'
$target = Join-Path $InstallDirectory 'Nuvora Code.exe'
# The separate ICO remains available for pinned shortcuts from older installs.
if ((Get-FileHash $icon).Hash -ne (Get-FileHash "$PSScriptRoot/../static/icon.ico").Hash) {
    throw 'The installed icon differs from the application icon.'
}
Add-Type -AssemblyName System.Drawing
$associated = [System.Drawing.Icon]::ExtractAssociatedIcon($target)
if (!$associated) { throw 'Windows cannot extract the application icon from the EXE.' }
$associated.Dispose()
$shell = New-Object -ComObject Shell.Application
# WScript.Shell replaces characters outside the active ANSI code page with
# question marks. Read all three Unicode paths from the Windows Shell instead.
function Get-ShortcutItem([string]$file) {
    return $shell.NameSpace((Split-Path $file)).ParseName((Split-Path $file -Leaf))
}
foreach ($file in @("$desktop\Narrow Signal Code.lnk", "$programs\Narrow Signal.lnk")) {
    if (!(Test-Path -LiteralPath $file)) { throw "Missing shortcut $file" }
    $item = Get-ShortcutItem $file
    $link = $item.GetLink
    if ($link.Path -ne $target) { throw "Unexpected target for $file ($($link.Path), expected $target)" }
    if ($link.WorkingDirectory -ne $InstallDirectory) {
        throw "Unexpected working directory for $file ($($link.WorkingDirectory), expected $InstallDirectory)"
    }
    [string]$iconPath = ''
    $index = $link.GetIconLocation([ref]$iconPath)
    if ($iconPath -ne $target -or $index -ne 0) { throw "Unexpected icon for $file ($iconPath,$index)" }
    if ($item.ExtendedProperty('System.AppUserModel.ID') -ne 'dev.nuvora.code' -or
        $item.ExtendedProperty('System.AppUserModel.ToastActivatorCLSID') -ne '{86E1B2A3-E013-43E3-ABF4-58244C63B5F4}') {
        throw "Invalid application identity for $file"
    }
}
foreach ($obsolete in @('Narrow Signal Reminders.lnk', 'Narrow Signal Code.lnk')) {
    $file = Join-Path $programs $obsolete
    if ((Test-Path $file) -and (Get-ShortcutItem $file).GetLink.Path -eq $target) { throw "Duplicate shortcut $file" }
}

# In the installer build job NSIS is available. Exercise the exact cleanup
# macro against disposable links without changing the installed shortcuts.
if ($env:NUVORA_MAKENSIS) {
    $check = Join-Path ([IO.Path]::GetTempPath()) ("ns-shortcuts-" + [Guid]::NewGuid().ToString('N') + ".exe")
    try {
        & $env:NUVORA_MAKENSIS /WX /V2 /INPUTCHARSET UTF8 "/DOUT_EXE=$check" "$PSScriptRoot/windows-shortcut-cleanup.nsi"
        if ($LASTEXITCODE -ne 0) { throw 'Could not compile the shortcut ownership test.' }
        $result = Start-Process -FilePath $check -PassThru -Wait
        if ($result.ExitCode -ne 0) { throw "Shortcut ownership test failed ($($result.ExitCode))." }
    } finally {
        if (Test-Path -LiteralPath $check) { Remove-Item -LiteralPath $check }
    }
}
