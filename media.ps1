# Reads what Spotify is playing from Windows' media controls (the same info
# shown in the volume pop-up) and prints one JSON line every second.
# It also listens for commands from the app on stdin: playpause, next, prev.
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and
    $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
})[0]

function Await($WinRtTask, $ResultType) {
    $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
    $netTask = $asTask.Invoke($null, @($WinRtTask))
    $netTask.Wait(-1) | Out-Null
    $netTask.Result
}

[Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime] | Out-Null
$manager = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) `
                 ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])

function Get-Spotify {
    $manager.GetSessions() | Where-Object { $_.SourceAppUserModelId -like '*Spotify*' } | Select-Object -First 1
}
function Invoke-Command2($cmd) {
    $s = Get-Spotify
    if (-not $s) { return }
    switch ($cmd) {
        'playpause' { Await ($s.TryTogglePlayPauseAsync()) ([bool]) | Out-Null }
        'next'      { Await ($s.TrySkipNextAsync()) ([bool]) | Out-Null }
        'prev'      { Await ($s.TrySkipPreviousAsync()) ([bool]) | Out-Null }
    }
}

# commands arrive on stdin; read them in the background so the loop never blocks
$stdin = New-Object System.IO.StreamReader([Console]::OpenStandardInput())
$cmdTask = $stdin.ReadLineAsync()

while ($true) {
    $out = @{ ok = $false }
    try {
        $session = $manager.GetSessions() | Where-Object { $_.SourceAppUserModelId -like '*Spotify*' } | Select-Object -First 1
        if ($session) {
            $props = Await ($session.TryGetMediaPropertiesAsync()) `
                           ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
            $timeline = $session.GetTimelineProperties()
            $playback = $session.GetPlaybackInfo()
            $out = @{
                ok         = $true
                title      = $props.Title
                artist     = $props.Artist
                album      = $props.AlbumTitle
                positionMs = [int64]$timeline.Position.TotalMilliseconds
                durationMs = [int64]$timeline.EndTime.TotalMilliseconds
                updatedMs  = [int64]$timeline.LastUpdatedTime.ToUnixTimeMilliseconds()
                playing    = ("$($playback.PlaybackStatus)" -eq 'Playing')
            }
        }
    } catch {}
    [Console]::Out.WriteLine(($out | ConvertTo-Json -Compress))
    [Console]::Out.Flush()
    # wait about a second (the app fills in the position between checks),
    # but react to a command right away and then report the new state
    for ($i = 0; $i -lt 10; $i++) {
        if ($cmdTask.IsCompleted) {
            $cmd = $cmdTask.Result
            if ($null -eq $cmd) { exit }          # the app closed
            try { Invoke-Command2 $cmd.Trim() } catch {}
            $cmdTask = $stdin.ReadLineAsync()
            Start-Sleep -Milliseconds 200         # give Spotify a moment to switch
            break
        }
        Start-Sleep -Milliseconds 100
    }
}
