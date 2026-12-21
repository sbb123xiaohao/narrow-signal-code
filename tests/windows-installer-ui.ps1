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
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessage(IntPtr h, uint msg, IntPtr w, string value);
    public static bool SetLocation(IntPtr root, string path) {
        IntPtr edit = IntPtr.Zero;
        EnumChildWindows(root, (h,p) => {
            if (Class(h) != "Edit" || !IsWindowVisible(h)) return true;
            edit = h;
            return false;
        }, IntPtr.Zero);
        return edit != IntPtr.Zero && SendMessage(edit, 0x0c, IntPtr.Zero, path) != IntPtr.Zero;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct Rect { public int left, top, right, bottom; }
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out Rect rect);
    public static void VerifyLayout(IntPtr root) {
        Rect frame;
        if (!GetWindowRect(root, out frame)) throw new Exception("Missing setup window");
        var controls = new List<IntPtr>();
        EnumChildWindows(root, (h,p) => {
            var type = Class(h);
            if (IsWindowVisible(h) && (type == "Button" || type == "Static" || type == "Edit"))
                controls.Add(h);
            return true;
        }, IntPtr.Zero);
        var seen = new Dictionary<IntPtr, Rect>();
        foreach (var h in controls) {
            Rect r;
            if (!GetWindowRect(h, out r) || r.right <= r.left || r.bottom <= r.top ||
                r.left < frame.left - 1 || r.right > frame.right + 1 ||
                r.top < frame.top - 1 || r.bottom > frame.bottom + 1)
                throw new Exception("Control outside setup window: " + Text(h));
            // Fractional scaling can round shared edges to adjacent pixels.
            foreach (var previous in seen) {
                var other = previous.Value;
                if (Math.Min(r.right, other.right) - Math.Max(r.left, other.left) > 1 &&
                    Math.Min(r.bottom, other.bottom) - Math.Max(r.top, other.top) > 1)
                    throw new Exception("Overlapping controls: " + Text(h) + " / " + Text(previous.Key));
            }
            seen.Add(h, r);
        }
    }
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
    public static bool ClickButton(IntPtr root, string caption) {
        bool clicked = false;
        EnumChildWindows(root, (h,p) => {
            if (IsWindowVisible(h) && Class(h) == "Button" && Text(h) == caption) {
                clicked = PostMessage(h, 0xf5, IntPtr.Zero, IntPtr.Zero);
                return false;
            }
            return true;
        }, IntPtr.Zero);
        return clicked;
    }
}
'@
}

function Test-FolderPicker($owner, $process) {
  # The shell can use the Windows display language even on an English NSIS page.
  if (![NuvoraInstallerUi]::ClickButton($owner, 'Browse' + [char]0x2026)) { throw 'Cannot open folder picker.' }
  $wait = [Diagnostics.Stopwatch]::StartNew()
  while (!$process.HasExited -and $wait.Elapsed.TotalSeconds -lt 15) {
    Start-Sleep -Milliseconds 150
    foreach ($dialog in [NuvoraInstallerUi]::Windows($process.Id)) {
      if ($dialog -eq $owner -or ![NuvoraInstallerUi]::IsWindowEnabled($dialog)) { continue }
      $cancel = [NuvoraInstallerUi]::GetDlgItem($dialog, 2)
      if ($cancel -eq [IntPtr]::Zero) { continue }
      $labels = @([NuvoraInstallerUi]::Contents($dialog) | ForEach-Object { $_.Replace('&', '') })
      if ([NuvoraInstallerUi]::Text($dialog) -cne 'Browse for Folder' -or
          $labels -cnotcontains 'Install location' -or $labels -cnotcontains 'New folder' -or
          $labels -cnotcontains 'OK' -or $labels -cnotcontains 'Cancel') {
        throw "Expected an English folder picker. Found $labels"
      }
      if (![NuvoraInstallerUi]::PostMessage($dialog, 0x111, [IntPtr]2, $cancel)) { throw 'Cannot cancel folder picker.' }
      return
    }
  }
  throw 'Folder picker did not open.'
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
$correctedPath = $false
$options = 'expanded'
$finished = $false
$observed = ''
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
      if ($options -eq 'invalid' -and ($content -join '|').Contains('This is a file.')) {
        if (![NuvoraInstallerUi]::ClickButton($window, 'OK')) { throw 'Cannot dismiss path error.' }
        $options = 'correcting'
        $lastClick = $timer.ElapsedMilliseconds
        continue
      }
      if ($SelectParent -and !$confirmedParent -and ($content -join '|').Contains($InstallDirectory)) {
        $yes = [NuvoraInstallerUi]::GetDlgItem($window, 6)
        if ($yes -ne [IntPtr]::Zero -and [NuvoraInstallerUi]::IsWindowVisible($yes)) {
          $no = [NuvoraInstallerUi]::GetDlgItem($window, 7)
          if ([NuvoraInstallerUi]::Text($yes).Replace('&', '') -cne 'Yes' -or
              [NuvoraInstallerUi]::Text($no).Replace('&', '') -cne 'No' -or
              ($content -join '|') -notmatch 'Use this separate folder') {
            throw 'Folder confirmation must use English text and buttons.'
          }
          $confirmedParent = [NuvoraInstallerUi]::PostMessage($window, 0x111, [IntPtr]6, $yes)
          continue
        }
      }
      # The file-copy screen has no primary action. Never advance it manually.
      if ($next -ne [IntPtr]::Zero -and (![NuvoraInstallerUi]::IsWindowVisible($next) -or
          ![NuvoraInstallerUi]::IsWindowEnabled($next))) { continue }
      $page = $content -join '|'
      # NSIS reuses the action button while destroying the previous page.
      # Wait for two matching observations before inspecting or clicking it.
      $snapshot = "$window|$label|$page"
      if ($snapshot -ne $observed) { $observed = $snapshot; continue }
      if ($label -cnotin @('Install now', 'Finish')) {
        throw "Unexpected installer dialog: $page"
      }
      if ($page -eq $lastPage -or $timer.ElapsedMilliseconds - $lastClick -lt 700) { continue }
      [NuvoraInstallerUi]::VerifyLayout($window)
      if ($label -ceq 'Install now') {
        foreach ($expected in @('Install Narrow Signal', 'Minimize', 'View license', 'Install options')) {
          if ($content -cnotcontains $expected) { throw "Missing English label: $expected" }
        }
        $hasFolder = $page -match 'Browse'
        if ($options -eq 'folding') {
          if ($hasFolder) { throw 'Install options did not collapse' }
          if (![NuvoraInstallerUi]::ClickButton($window, 'Install options')) { throw 'Cannot reopen options' }
          $options = 'reopening'
          $lastClick = $timer.ElapsedMilliseconds
          continue
        }
        if (!$hasFolder -or $content -cnotcontains 'Install location' -or $content -cnotcontains 'Use default' -or
            $content -cnotcontains 'Desktop shortcut' -or $content -cnotcontains 'Add to Start menu' -or
            $content -contains 'Clear local data') {
          throw "Unexpected first-install options: $page"
        }
        if ($options -eq 'expanded') {
          if (![NuvoraInstallerUi]::ClickButton($window, 'Install options')) { throw 'Cannot collapse options' }
          $options = 'folding'
          $lastClick = $timer.ElapsedMilliseconds
          continue
        }
        if ($options -eq 'reopening') {
          Test-FolderPicker $window $process
          $options = 'verified'
          $lastClick = $timer.ElapsedMilliseconds
          continue
        }
        # Try the existing file as an installation location. The same wizard
        # must accept a corrected path without losing the parent fixture.
        if ($SelectParent -and !$correctedPath) {
          if ($options -eq 'correcting') {
            if (![NuvoraInstallerUi]::SetLocation($window, $parent)) { throw 'Cannot correct location.' }
            $correctedPath = $true
            $options = 'verified'
          } else {
            if ($options -eq 'invalid') { throw 'Installer did not reject an existing file.' }
            if (![NuvoraInstallerUi]::SetLocation($window, (Join-Path $parent 'keep.txt')) -or
                ![NuvoraInstallerUi]::PostMessage($window, 0x111, [IntPtr]1, $next)) {
              throw 'Cannot test an invalid location.'
            }
            $options = 'invalid'
            $lastClick = $timer.ElapsedMilliseconds
            continue
          }
        }
      } else {
        $finished = $content -ccontains 'Narrow Signal is ready' -and $content -ccontains 'Open Narrow Signal now'
        if (!$finished) { continue }
      }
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
  if ($pages.Count -ne 2 -or $options -ne 'verified' -or !$finished) {
    throw 'Expected the combined installation options and the completion screen.'
  }
  if ($SelectParent -and (!$correctedPath -or !$confirmedParent -or (Get-Content -LiteralPath (Join-Path $parent 'keep.txt') -Raw) -ne 'keep')) {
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
