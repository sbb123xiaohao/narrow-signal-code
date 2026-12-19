param(
  [Parameter(Mandatory = $true)][string]$Setup,
  [Parameter(Mandatory = $true)][string]$InstallDirectory,
  [switch]$SelectParent
)

# Installs through the actual wizard into a new folder. The caller checks and
# uninstalls the resulting application; never run over an existing installation.
$ErrorActionPreference = 'Stop'
$Setup = (Resolve-Path -LiteralPath $Setup).Path
$InstallDirectory = [IO.Path]::GetFullPath($InstallDirectory)
$registration = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\c6ae03d5-1508-5046-bd1e-d105074e41b3'
$installKey = 'HKCU:\Software\c6ae03d5-1508-5046-bd1e-d105074e41b3'
if ((Test-Path -LiteralPath $registration) -or (Test-Path -LiteralPath $installKey) -or
    (Test-Path -LiteralPath $InstallDirectory)) {
  throw 'Wizard regression requires no registered installation and a nonexistent target folder.'
}

if (-not ('NuvoraInstallerUi' -as [type])) {
  Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class NuvoraInstallerUi {
    public delegate bool Callback(IntPtr h, IntPtr p);
    [DllImport("user32.dll")] static extern bool EnumWindows(Callback cb, IntPtr p);
    [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr root, Callback cb, IntPtr p);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder text, int count);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder text, int count);
    [DllImport("user32.dll")] public static extern IntPtr GetDlgItem(IntPtr h, int id);
    [DllImport("user32.dll")] public static extern bool IsWindowEnabled(IntPtr h);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint message, IntPtr w, IntPtr l);
    public static string Text(IntPtr h) {
        var text = new StringBuilder(2048); GetWindowText(h, text, text.Capacity); return text.ToString();
    }
    public static string Class(IntPtr h) {
        var text = new StringBuilder(128); GetClassName(h, text, text.Capacity); return text.ToString();
    }
    public static IntPtr[] Windows(int processId) {
        var list = new List<IntPtr>();
        EnumWindows((h,p) => {
            uint id; GetWindowThreadProcessId(h, out id);
            if (id == processId && Class(h) == "#32770" && IsWindowVisible(h)) list.Add(h);
            return true;
        }, IntPtr.Zero);
        return list.ToArray();
    }
    public static string[] Contents(IntPtr root) {
        var list = new List<string>();
        EnumChildWindows(root, (h,p) => {
            var text = Text(h);
            if (IsWindowVisible(h) && !String.IsNullOrEmpty(text)) list.Add(text);
            return true;
        }, IntPtr.Zero);
        return list.ToArray();
    }
}
'@
}

$start = New-Object Diagnostics.ProcessStartInfo
$start.FileName = $Setup
$start.Arguments = '/D=' + $InstallDirectory
if ($SelectParent) {
  $parent = Split-Path -Parent $InstallDirectory
  if ((Split-Path -Leaf $InstallDirectory) -ne 'Narrow Signal Code' -or
      !(Test-Path -LiteralPath (Join-Path $parent 'keep.txt'))) {
    throw 'Parent regression requires a dedicated fixture with keep.txt and a new Narrow Signal Code child.'
  }
  $start.Arguments = '/D=' + $parent
}
$start.WorkingDirectory = Split-Path -Parent $Setup
$start.UseShellExecute = $false
$start.CreateNoWindow = $true
$start.WindowStyle = [Diagnostics.ProcessWindowStyle]::Hidden
$start.EnvironmentVariables.Remove('ELECTRON_RUN_AS_NODE')
$process = [Diagnostics.Process]::Start($start)
$timer = [Diagnostics.Stopwatch]::StartNew()
$lastPage = ''
$lastClick = -1000
$confirmedParent = $false
$pages = New-Object 'System.Collections.Generic.HashSet[string]'
try {
  while (-not $process.HasExited -and $timer.Elapsed.TotalSeconds -lt 120) {
    foreach ($window in [NuvoraInstallerUi]::Windows($process.Id)) {
      # Parent dialogs can be disabled by an error message. Only interact with
      # this installer's enabled dialog to avoid re-entering a blocked page.
      if (-not [NuvoraInstallerUi]::IsWindowEnabled($window)) { continue }
      $next = [NuvoraInstallerUi]::GetDlgItem($window, 1)
      $label = [NuvoraInstallerUi]::Text($next)
      $content = @([NuvoraInstallerUi]::Contents($window))
      if ($SelectParent -and !$confirmedParent -and ($content -join '|').Contains($InstallDirectory)) {
        $yes = [NuvoraInstallerUi]::GetDlgItem($window, 6)
        if ($yes -ne [IntPtr]::Zero -and [NuvoraInstallerUi]::IsWindowVisible($yes)) {
          $confirmedParent = [NuvoraInstallerUi]::PostMessage($window, 0x111, [IntPtr]6, $yes)
          continue
        }
      }
      if ($label -notmatch 'Next|Install|Finish|Close|下一步|安装|完成|关闭') {
        throw ('Unexpected installer dialog: ' + ($content -join ' | '))
      }
      if (-not [NuvoraInstallerUi]::IsWindowEnabled($next)) { continue }
      $page = $content -join '|'
      if ($page -eq $lastPage -or $timer.ElapsedMilliseconds - $lastClick -lt 700) { continue }
      [void]$pages.Add($page)
      Write-Output ('Wizard: ' + $label)
      # Send the button's BN_CLICKED notification to run the page leave callback.
      # BM_CLICK can be ignored when a background test dialog is not active.
      if (-not [NuvoraInstallerUi]::PostMessage($window, 0x111, [IntPtr]1, $next)) {
        throw 'Could not advance the installer wizard.'
      }
      $lastPage = $page
      $lastClick = $timer.ElapsedMilliseconds
    }
    Start-Sleep -Milliseconds 150
    $process.Refresh()
  }
  if (-not $process.HasExited) { throw 'Installer wizard did not finish within 120 seconds.' }
  if ($process.ExitCode -ne 0) { throw "Installer exited with code $($process.ExitCode)." }
  if ($pages.Count -lt 4) { throw 'Welcome, directory, shortcuts and finish pages were not all exercised.' }
  if ($SelectParent -and (!$confirmedParent -or (Get-Content -LiteralPath (Join-Path $parent 'keep.txt') -Raw) -ne 'keep')) {
    throw 'Setup did not confirm the independent subfolder or changed the parent fixture.'
  }
  if (!(Test-Path -LiteralPath (Join-Path $InstallDirectory 'Nuvora Code.exe')) -or
      (Get-ItemPropertyValue -LiteralPath $registration -Name InstallLocation) -ne $InstallDirectory) {
    throw 'Installer did not register the selected new directory.'
  }
  Write-Output "Wizard passed: $($pages.Count) pages; $InstallDirectory"
} finally {
  if (-not $process.HasExited) { $process.Kill(); $process.WaitForExit() }
  $process.Dispose()
}
