# A small window for inputtest.mjs. Prints what really arrived, one JSON line per event.
# Waits until nobody has used the PC for 20 s, so the test never types into real work.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type -ReferencedAssemblies System.Windows.Forms, System.Drawing -TypeDefinition @'
using System; using System.Runtime.InteropServices; using System.Windows.Forms;
public static class U {
  [StructLayout(LayoutKind.Sequential)] public struct L { public uint s, t; }
  [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref L l);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, System.Text.StringBuilder s, int n);
  public static string Class(IntPtr h) { var s = new System.Text.StringBuilder(80); GetClassName(h, s, 80); return s.ToString(); }
  public static double Idle() { var l = new L(); l.s = 8; GetLastInputInfo(ref l); return unchecked((uint)Environment.TickCount - l.t) / 1000.0; }
}
'@
[void][U]::SetProcessDPIAware()
[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false
function Say($o) { [Console]::Out.WriteLine(($o | ConvertTo-Json -Compress)); [Console]::Out.Flush() }
$end = (Get-Date).AddSeconds(40)
while ([U]::Idle() -lt 20) { if ((Get-Date) -gt $end) { Say @{ e = 'busy' }; exit 3 }; Start-Sleep -Milliseconds 500 }

$f = New-Object Windows.Forms.Form
$f.Text = 'PCRemote uji input'; $f.StartPosition = 'Manual'; $f.Location = '200,200'; $f.Size = '640,420'; $f.TopMost = $true
$f.BackColor = [Drawing.Color]::FromArgb(200, 40, 20)
$t = New-Object Windows.Forms.TextBox
$t.Multiline = $true; $t.Location = '20,20'; $t.Size = '580,120'; $t.Font = New-Object Drawing.Font('Segoe UI', 14)
$p = New-Object Windows.Forms.Panel
$p.Location = '20,160'; $p.Size = '580,200'; $p.BackColor = [Drawing.Color]::FromArgb(20, 60, 220)
$f.Controls.AddRange(@($t, $p))
foreach ($c in $t, $p) {
  $n = if ($c -eq $t) { 'text' } else { 'panel' }
  $c.Add_MouseDown({ Say @{ e = 'down'; on = $n; b = "$($_.Button)"; n = $_.Clicks; x = $_.X; y = $_.Y } }.GetNewClosure())
  $c.Add_MouseUp({ Say @{ e = 'up'; on = $n; b = "$($_.Button)"; x = $_.X; y = $_.Y } }.GetNewClosure())
}
$t.Add_MouseWheel({ Say @{ e = 'wheel'; d = $_.Delta; ctrl = [bool]([Windows.Forms.Control]::ModifierKeys -band 'Control') } })
$t.Add_KeyDown({ Say @{ e = 'key'; k = "$($_.KeyData)" }; if ("$($_.KeyData)" -eq 'A, Control') { $t.SelectAll() } }) # not built in for several lines
$t.Add_KeyUp({ Say @{ e = 'keyup'; k = "$($_.KeyCode)" } })
$t.Add_TextChanged({ Say @{ e = 'text'; s = $t.Text } })
$f.Add_Shown({
  $f.Activate(); [void]$t.Focus()
  $a = $t.PointToScreen('0,0'); $b = $p.PointToScreen('0,0')
  $c = [Windows.Forms.Clipboard]::GetDataObject()
  $clip = if (-not $c -or $c.GetFormats().Count -eq 0) { 'empty' } elseif ($c.GetFormats() | Where-Object { $_ -notmatch 'Text|String|Locale|Clipboard|History|Chromium' }) { 'other' } else { 'text' }
  Say @{ e = 'ready'; clip = $clip; text = @($a.X, $a.Y, $t.Width, $t.Height); panel = @($b.X, $b.Y, $p.Width, $p.Height); front = ([U]::GetForegroundWindow() -eq $f.Handle) }
})
# Lost the front to something else: leave at once, the test stops with us.
$w = New-Object Windows.Forms.Timer; $w.Interval = 50
$w.Add_Tick({
  $h = [U]::GetForegroundWindow()
  if ($h -eq $f.Handle) { $script:seen = $true; $script:away = 0; return }
  # Windows reports no window at all for a moment while the focus moves.
  if ($script:seen -and ($h -ne [IntPtr]::Zero -or ++$script:away -gt 5)) { Say @{ e = 'lost'; to = [U]::Class($h) }; $f.Close() }
})
$w.Start()
$kill = New-Object Windows.Forms.Timer; $kill.Interval = 30000; $kill.Add_Tick({ $f.Close() }); $kill.Start()
[void]$f.ShowDialog()
