param(
  [Parameter(Mandatory = $true)][string]$Setup,
  [Parameter(Mandatory = $true)][string]$InstallDirectory,
  [switch]$HoldUntilExit
)

# Exercise the real directory swap on the disposable native-validation install.
$ErrorActionPreference = 'Stop'
$registration = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\c6ae03d5-1508-5046-bd1e-d105074e41b3'
$parent = Split-Path -Parent $InstallDirectory
if ((Get-ItemPropertyValue $registration DisplayVersion) -ne '0.0.0' -or
    (Get-ItemPropertyValue $registration InstallLocation) -ne $InstallDirectory -or
    [IO.Directory]::GetDirectories($parent, '*.tmp').Length) {
  throw 'Expected a disposable upgrade fixture with no outstanding staging directories.'
}

if (-not ('SetupFolderLock' -as [type])) {
  Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
public static class SetupFolderLock {
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern SafeFileHandle CreateFile(string name, uint access, FileShare share, IntPtr security,
                                            FileMode mode, uint flags, IntPtr template);
    public static SafeFileHandle Open(string path) {
        // Deny DELETE sharing only on the staging directory. Keep extraction
        // and the validation process free to read and write every file in it.
        const uint listDirectory = 1, backupSemantics = 0x02000000;
        return CreateFile(path, listDirectory, FileShare.ReadWrite, IntPtr.Zero, FileMode.Open, backupSemantics, IntPtr.Zero);
    }
}
'@
}

$probe = Join-Path $InstallDirectory 'previous-version.txt'
if ($HoldUntilExit) { [IO.File]::WriteAllText($probe, 'previous') }
$process = Start-Process -FilePath $Setup -ArgumentList '/S' -PassThru
$timer = [Diagnostics.Stopwatch]::StartNew()
$handle = $null
try {
  while (!$process.HasExited -and $timer.Elapsed.TotalSeconds -lt 120) {
    $stage = [IO.Directory]::GetDirectories($parent, '*.tmp') | Select-Object -First 1
    if ($stage) {
      $handle = [SetupFolderLock]::Open($stage)
      if (!$handle.IsInvalid) { break }
      $handle.Dispose()
    }
    Start-Sleep -Milliseconds 25
  }
  if (!$handle -or $handle.IsInvalid) { throw 'Missed the staging directory.' }
  # The old folder is moved only after the staged app passes validation.
  while (![IO.Directory]::Exists("$stage.old")) {
    if ($process.HasExited -or $timer.Elapsed.TotalSeconds -ge 120) { throw 'Upgrade did not reach the swap.' }
    Start-Sleep -Milliseconds 25
  }
  if ($HoldUntilExit) {
    if (!$process.WaitForExit(20000)) { throw 'The locked upgrade timed out.' }
    if ($process.ExitCode -ne 1603) { throw "Locked upgrade returned $($process.ExitCode) instead of 1603." }
    if (!(Test-Path (Join-Path $InstallDirectory 'Nuvora Code.exe')) -or
        [IO.File]::ReadAllText($probe) -ne 'previous' -or
        (Get-ItemPropertyValue $registration DisplayVersion) -ne '0.0.0' -or (Test-Path "$stage.old")) {
      throw 'Failed upgrade did not restore the original installation.'
    }
  } else {
    Start-Sleep -Milliseconds 900
    $handle.Dispose()
    if (!$process.WaitForExit(30000) -or $process.ExitCode -ne 0 -or (Test-Path $probe)) {
      throw 'Upgrade did not finish after the temporary lock was released.'
    }
  }
} finally {
  if ($handle) { $handle.Dispose() }
  $process.Dispose()
}
# Windows can keep the empty directory alive until our test handle closes.
if ($HoldUntilExit -and [IO.Directory]::Exists($stage)) { [IO.Directory]::Delete($stage) }
