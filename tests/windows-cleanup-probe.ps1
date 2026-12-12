param(
    [Parameter(Mandatory)][string]$Setup,
    [Parameter(Mandatory)][string]$InstallDirectory
)

$ErrorActionPreference = 'Stop'
$workspace = Join-Path $env:USERPROFILE '.nuvora-code'
$profileData = Join-Path $env:APPDATA 'Nuvora Code'
$alternativeData = Join-Path $env:APPDATA 'nuvora-code'
$run = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$startup = 'dev.nuvora.code'
$program = Join-Path $InstallDirectory 'Nuvora Code.exe'
$uninstaller = Join-Path $InstallDirectory 'Uninstall Narrow Signal.exe'
$project = Join-Path $workspace '保留项目'
$source = Join-Path $project 'source.txt'
$marker = Join-Path $workspace 'keep.txt'
$keys = Join-Path $profileData 'model-keys/test.bin'
$cache = Join-Path $profileData 'Cache/test'
$download = Join-Path $profileData 'updates/versions/test.zip'
$setupRecord = Join-Path $env:LOCALAPPDATA 'Nuvora Code Setup/protected-projects.json'
$ownedTask = 'dev.nuvora.code.schedule.' + [Guid]::NewGuid().ToString('N').Substring(0,12)
$otherTask = 'dev.nuvora.code.schedule.' + [Guid]::NewGuid().ToString('N').Substring(0,12)

if (($env:NUVORA_HOME) -or (@($workspace,$profileData,$alternativeData,$InstallDirectory,$setupRecord) | Where-Object { Test-Path $_ }) -or
    (Get-ItemProperty -Path $run -Name $startup -ErrorAction SilentlyContinue)) {
    throw 'Use a fresh Windows test profile for the cleanup regression.'
}

function Invoke-Installer($File, $Arguments) {
    $result = Start-Process -FilePath $File -ArgumentList $Arguments -Wait -PassThru -WindowStyle Hidden
    if ($result.ExitCode -ne 0) { throw "$File exited with $($result.ExitCode)" }
}
function Write-Fixture($File, $Value) {
    New-Item -ItemType Directory -Path (Split-Path $File) -Force | Out-Null
    Set-Content -LiteralPath $File -Value $Value -NoNewline
}
function Assert-Project {
    if ((Get-Content -LiteralPath $source -Raw) -ne 'source content') { throw 'Project file was altered' }
}

try {
    Invoke-Installer $Setup "/S /D=$InstallDirectory"
    Write-Fixture $source 'source content'
    Write-Fixture $marker 'personal data'
    Write-Fixture $keys 'saved key fixture'
    Write-Fixture $cache 'cache fixture'
    Write-Fixture $download 'downloaded update fixture'
    $env:NUVORA_TEST_WORKSPACE = $workspace
    $env:NUVORA_TEST_PROJECT = $project
    $register = @'
import path from 'node:path';
import { Store } from './dist/server/store.js';
const store = await Store.open(path.join(process.env.NUVORA_TEST_WORKSPACE, 'workspace.sqlite'));
try { store.openProject(process.env.NUVORA_TEST_PROJECT); }
finally { store.db.close(); }
'@
    node --input-type=module -e $register
    if ($LASTEXITCODE -ne 0) { throw 'Project registration failed' }

    if (!(Test-Path $run)) { New-Item -Path $run -Force | Out-Null }
    New-ItemProperty -Path $run -Name $startup -Value ('"' + $program + '"') | Out-Null
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = New-ScheduledTaskPrincipal -UserId $identity.Name -LogonType Interactive
    $settings = New-ScheduledTaskSettingsSet -Hidden
    $ownAction = New-ScheduledTaskAction -Execute $program -Argument '"--schedule-tick"'
    $otherAction = New-ScheduledTaskAction -Execute (Join-Path $env:SystemRoot 'System32/cmd.exe') -Argument '/c exit'
    Register-ScheduledTask -TaskName $ownedTask -Principal $principal -Settings $settings -Action $ownAction | Out-Null
    Register-ScheduledTask -TaskName $otherTask -Principal $principal -Settings $settings -Action $otherAction | Out-Null

    Invoke-Installer $uninstaller '/S'
    if (!(Test-Path $keys) -or !(Test-Path $marker)) { throw 'Keep-data uninstall removed personal data' }
    if ((Test-Path $cache) -or (Test-Path $download)) { throw 'Runtime caches were left behind' }
    if (Get-ItemProperty -Path $run -Name $startup -ErrorAction SilentlyContinue) { throw 'Startup entry was left behind' }
    if (Get-ScheduledTask -TaskName $ownedTask -ErrorAction SilentlyContinue) { throw 'App scheduler was left behind' }
    if (!(Get-ScheduledTask -TaskName $otherTask -ErrorAction SilentlyContinue)) { throw 'Unrelated scheduler was removed' }
    Assert-Project

    Invoke-Installer $Setup "/S /D=$InstallDirectory"
    Invoke-Installer $uninstaller '/S /PURGE'
    if ((Test-Path $keys) -or (Test-Path $marker) -or (Test-Path (Join-Path $workspace 'workspace.sqlite'))) {
        throw 'Purge left default personal data'
    }
    if (!(Test-Path $setupRecord)) { throw 'Project protection record was not saved' }
    Assert-Project

    Invoke-Installer $Setup "/S /D=$InstallDirectory"
    Write-Fixture $marker 'new personal data'
    Invoke-Installer $uninstaller '/S /PURGE'
    if (Test-Path $marker) { throw 'The second purge left personal data' }
    Assert-Project
} finally {
    foreach ($name in @($ownedTask,$otherTask)) {
        Unregister-ScheduledTask -TaskName $name -Confirm:$false -ErrorAction SilentlyContinue
    }
}
