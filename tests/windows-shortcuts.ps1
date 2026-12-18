param([Parameter(Mandatory)][string]$InstallDirectory)

$ErrorActionPreference = 'Stop'
$desktop = [Environment]::GetFolderPath('Desktop')
$programs = [Environment]::GetFolderPath('Programs')
$icon = Join-Path $InstallDirectory 'resources\narrow-signal.ico'
$target = Join-Path $InstallDirectory 'Nuvora Code.exe'
if ((Get-FileHash $icon).Hash -ne (Get-FileHash "$PSScriptRoot/../static/icon.ico").Hash) {
    throw 'The installed icon differs from the application icon.'
}
$shell = New-Object -ComObject Shell.Application
$shortcut = New-Object -ComObject WScript.Shell
foreach ($file in @("$desktop\Narrow Signal Code.lnk", "$programs\Narrow Signal.lnk")) {
    if (!(Test-Path -LiteralPath $file)) { throw "Missing shortcut $file" }
    $link = $shortcut.CreateShortcut($file)
    if ($link.TargetPath -ne $target -or $link.WorkingDirectory -ne $InstallDirectory) { throw "Invalid target for $file" }
    if ($link.IconLocation -ne "$icon,0") { throw "Invalid icon for $file" }
    $item = $shell.NameSpace((Split-Path $file)).ParseName((Split-Path $file -Leaf))
    if ($item.ExtendedProperty('System.AppUserModel.ID') -ne 'dev.nuvora.code' -or
        $item.ExtendedProperty('System.AppUserModel.ToastActivatorCLSID') -ne '{86E1B2A3-E013-43E3-ABF4-58244C63B5F4}') {
        throw "Invalid application identity for $file"
    }
}
foreach ($obsolete in @('Narrow Signal Reminders.lnk', 'Narrow Signal Code.lnk')) {
    $file = Join-Path $programs $obsolete
    if ((Test-Path $file) -and $shortcut.CreateShortcut($file).TargetPath -eq $target) { throw "Duplicate shortcut $file" }
}
