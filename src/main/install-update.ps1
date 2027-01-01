param(
    [Parameter(Mandatory = $true)][ValidateSet('nsis', 'portable')][string]$Mode,
    [Parameter(Mandatory = $true)][string]$Installer,
    [Parameter(Mandatory = $true)][string]$Staging,
    [Parameter(Mandatory = $true)][int]$ParentId,
    [Parameter(Mandatory = $true)][string]$Digest,
    [Parameter(Mandatory = $true)][string]$Destination,
    [string]$PortableTarget = ''
)
$ErrorActionPreference = 'Stop'
$log = Join-Path $Staging 'installer.log'

function Resolve-CanonicalPath([string]$PathValue) {
    $full = [System.IO.Path]::GetFullPath($PathValue)
    if (Test-Path -LiteralPath $full) {
        return (Get-Item -LiteralPath $full -Force).FullName.TrimEnd('\', '/')
    }
    return $full.TrimEnd('\', '/')
}

function Get-Sha256Hex([string]$LiteralPath) {
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        $stream = [System.IO.File]::OpenRead($LiteralPath)
        try {
            return [System.BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '')
        } finally {
            $stream.Dispose()
        }
    } finally {
        $sha.Dispose()
    }
}

function Get-ApplicationProcesses([string]$Name, [string]$Executable) {
    foreach ($candidate in [System.Diagnostics.Process]::GetProcessesByName($Name)) {
        try {
            # Retain the original handle before checking identity; never terminate a reused PID.
            $null = $candidate.Handle
            if (-not $candidate.HasExited) {
                $candidatePath = Resolve-CanonicalPath $candidate.MainModule.FileName
                if ([string]::Equals($candidatePath, $Executable, [System.StringComparison]::OrdinalIgnoreCase)) {
                    $candidate
                    continue
                }
            }
        } catch {
            # A process may exit concurrently while its MainModule is being inspected.
            try {
                $candidate.Refresh()
                $null = $candidate.WaitForExit(100)
                $candidate.Refresh()
            } catch {}
            if (-not $candidate.HasExited) { throw }
        }
        $candidate.Dispose()
    }
}

function Get-TrackedProcesses([array]$Targets) {
    $seen = @{}
    foreach ($target in $Targets) {
        foreach ($proc in @(Get-ApplicationProcesses $target.Name $target.Executable)) {
            if ($seen.ContainsKey($proc.Id)) {
                $proc.Dispose()
            } else {
                $seen[$proc.Id] = $true
                $proc
            }
        }
    }
}

try {
    $parent = Get-Process -Id $ParentId -ErrorAction Stop
    # Hold the original process handle so a reused PID cannot identify a new process.
    $null = $parent.Handle
    $executable = Resolve-CanonicalPath $parent.MainModule.FileName
    $processName = $parent.ProcessName
    $destinationFull = Resolve-CanonicalPath $Destination
    $targets = @(@{ Name = $processName; Executable = $executable })
    $portableFull = ''

    if ($Mode -eq 'portable') {
        if ([string]::IsNullOrWhiteSpace($PortableTarget)) {
            throw 'Portable target executable path is required.'
        }
        if (-not (Test-Path -LiteralPath $PortableTarget -PathType Leaf)) {
            throw 'Application executable does not match the installation directory.'
        }
        $portableFull = Resolve-CanonicalPath $PortableTarget
        $portableDir = Resolve-CanonicalPath ([System.IO.Path]::GetDirectoryName($portableFull))
        if (-not [string]::Equals(
            $portableDir, $destinationFull,
            [System.StringComparison]::OrdinalIgnoreCase
        )) {
            throw 'Application executable does not match the installation directory.'
        }
        if (-not [string]::Equals($portableFull, $executable, [System.StringComparison]::OrdinalIgnoreCase)) {
            $targets += @{
                Name = [System.IO.Path]::GetFileNameWithoutExtension($portableFull)
                Executable = $portableFull
            }
        }
    } else {
        $exeDir = Resolve-CanonicalPath ([System.IO.Path]::GetDirectoryName($executable))
        if (-not [string]::Equals(
            $exeDir, $destinationFull,
            [System.StringComparison]::OrdinalIgnoreCase
        )) {
            throw 'Application executable does not match the installation directory.'
        }
    }

    $ready = Join-Path $Staging 'helper.ready'
    $grace = [System.Diagnostics.Stopwatch]::StartNew()
    [System.IO.File]::WriteAllText("$ready.tmp", [string]$PID)
    [System.IO.File]::Move("$ready.tmp", $ready)

    # Wait for every instance of this installed executable (and portable wrapper), including survivors after the parent exits.
    do {
        $running = @(Get-TrackedProcesses $targets)
        if ($running.Count -eq 0 -and $parent.HasExited) { break }
        $remaining = 5000 - $grace.ElapsedMilliseconds
        if ($remaining -le 0) { break }
        foreach ($process in $running) { $process.Dispose() }
        Start-Sleep -Milliseconds ([int][Math]::Min(100, $remaining))
    } while ($true)

    # Include the held parent even if it disappeared from a process enumeration snapshot.
    if (-not $parent.HasExited -and $running.Id -notcontains $parent.Id) { $running += $parent }
    try {
        foreach ($process in $running) {
            if (-not $process.HasExited) {
                try { $process.Kill() } catch {
                    try { $process.Refresh() } catch {}
                    if (-not $process.HasExited) { throw }
                }
            }
        }
        $termination = [System.Diagnostics.Stopwatch]::StartNew()
        foreach ($process in $running) {
            $remaining = [Math]::Max(0, 5000 - $termination.ElapsedMilliseconds)
            if (-not $process.WaitForExit([int]$remaining)) {
                throw "Application process $($process.Id) did not terminate; installation cancelled."
            }
        }
    } finally {
        foreach ($process in $running) {
            if (-not [object]::ReferenceEquals($process, $parent)) { $process.Dispose() }
        }
    }

    if (-not [string]::Equals(
        (Get-Sha256Hex $Installer), $Digest,
        [System.StringComparison]::OrdinalIgnoreCase
    )) {
        throw 'Installer SHA-256 verification failed.'
    }

    $remainingProcesses = @(Get-TrackedProcesses $targets)
    try {
        if (-not $parent.HasExited -or $remainingProcesses.Count -ne 0) {
            throw 'Application is still running; installation cancelled.'
        }
    } finally {
        foreach ($process in $remainingProcesses) { $process.Dispose() }
    }

    if ($Mode -eq 'portable') {
        $backup = "$portableFull.previous-$PID.bak"
        $nextTemp = "$portableFull.next-$PID.tmp"
        if (Test-Path -LiteralPath $backup) { Remove-Item -LiteralPath $backup -Force }
        if (Test-Path -LiteralPath $nextTemp) { Remove-Item -LiteralPath $nextTemp -Force }
        [System.IO.File]::Copy($Installer, $nextTemp, $true)
        if (-not [string]::Equals(
            (Get-Sha256Hex $nextTemp), $Digest,
            [System.StringComparison]::OrdinalIgnoreCase
        )) {
            Remove-Item -LiteralPath $nextTemp -Force -ErrorAction SilentlyContinue
            throw 'Staged portable executable verification failed.'
        }
        $movedOld = $false
        $replaceWatch = [System.Diagnostics.Stopwatch]::StartNew()
        while ($true) {
            try {
                [System.IO.File]::Move($portableFull, $backup)
                $movedOld = $true
                break
            } catch {
                if ($replaceWatch.ElapsedMilliseconds -ge 5000) {
                    Remove-Item -LiteralPath $nextTemp -Force -ErrorAction SilentlyContinue
                    throw
                }
                Start-Sleep -Milliseconds 100
            }
        }
        try {
            [System.IO.File]::Move($nextTemp, $portableFull)
        } catch {
            if ($movedOld -and -not (Test-Path -LiteralPath $portableFull) -and (Test-Path -LiteralPath $backup)) {
                [System.IO.File]::Move($backup, $portableFull)
            }
            Remove-Item -LiteralPath $nextTemp -Force -ErrorAction SilentlyContinue
            throw
        }
        Remove-Item -LiteralPath $backup -Force -ErrorAction SilentlyContinue
        Start-Process -FilePath $portableFull -ArgumentList @('--updated') -WorkingDirectory $destinationFull | Out-Null
    } else {
        # Electron-builder NSIS silent update mode, relaunch after installation, preserve the current install directory.
        # NSIS requires /D to be last and its path to be unquoted.
        $setup = Start-Process -FilePath $Installer -ArgumentList @('/S', '--updated', '--force-run', "/D=$destinationFull") -PassThru
        $setup.WaitForExit()
        if ($setup.ExitCode -ne 0) { throw "Installer exited with code $($setup.ExitCode)." }
    }

    # Staging is the native-created temporary directory, never a renderer-supplied path.
    Remove-Item -LiteralPath $Staging -Recurse -Force
} catch {
    $_ | Out-String | Set-Content -LiteralPath $log -Encoding UTF8
    exit 1
}
