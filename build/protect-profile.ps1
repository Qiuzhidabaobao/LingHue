# Shared by the Windows installer (before the old uninstaller) and the startup
# fallback. Keep this file ASCII for Windows PowerShell 5.1. Paths are literal.
param(
    [Parameter(Mandatory)][string]$Profile,
    [Parameter(Mandatory)][string]$Install,
    [string]$OldInstall,
    [string]$OldUserInstall,
    [string]$Installer
)
$ErrorActionPreference = 'Stop'
function Get-NormalPath([string]$Path) {
    if (-not [IO.Path]::IsPathRooted($Path)) { throw 'Expected an absolute path' }
    return [IO.Path]::GetFullPath($Path).TrimEnd('\')
}
function Test-Within([string]$Parent, [string]$Child) {
    return ($Child + '\').StartsWith($Parent + '\', [StringComparison]::OrdinalIgnoreCase)
}
function Get-InstallerDigest([string]$Path) {
    $hash = [Security.Cryptography.SHA256]::Create()
    $stream = [IO.File]::OpenRead($Path)
    try { return [BitConverter]::ToString($hash.ComputeHash($stream)) }
    finally { $stream.Dispose(); $hash.Dispose() }
}
function Copy-ProfileEntry([IO.FileSystemInfo]$Entry, [string]$Destination) {
    if ($Entry.Attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw "Cannot safely copy link: $($Entry.FullName)"
    }
    $target = [IO.Path]::Combine($Destination, $Entry.Name)
    if ($Entry -is [IO.DirectoryInfo]) {
        [void][IO.Directory]::CreateDirectory($target)
        foreach ($child in $Entry.EnumerateFileSystemInfos()) {
            Copy-ProfileEntry $child $target
        }
    } else {
        [IO.File]::Copy($Entry.FullName, $target, $false)
        if ([IO.FileInfo]::new($target).Length -ne $Entry.Length) { throw "Incomplete copy: $target" }
    }
}

$Profile = Get-NormalPath $Profile
$roots = @($Install, $OldInstall, $OldUserInstall) | Where-Object { $_ } |
    ForEach-Object { Get-NormalPath $_ } | Select-Object -Unique
$alternate = "$Profile-Profile"
$pointer = [IO.Path]::Combine($Profile, 'data-location.json')
$alternatePointer = [IO.Path]::Combine($alternate, 'data-location.json')
if ([IO.File]::Exists($alternatePointer)) {
    $Profile = $alternate
    $pointer = $alternatePointer
}
$source = $Profile
if ([IO.File]::Exists($pointer)) {
    $source = Get-NormalPath (([IO.File]::ReadAllText($pointer) | ConvertFrom-Json).dataDir)
}
$outputPointer = $pointer
$parentProfile = $false
$mixed = $false
$move = $false
$relocate = $false
foreach ($root in $roots) {
    if ($Installer -and (Test-Within $root $Installer)) { $relocate = $true }
    if ((Test-Within $root $Profile) -or (Test-Within $Profile $root)) {
        # Even the default bootstrap file is at risk if the app was installed there.
        $outputPointer = $alternatePointer
    }
    if ((Test-Within $root $source) -or (Test-Within $source $root)) { $move = $true }
    if ($root -eq $source) { $mixed = $true }
    elseif (Test-Within $source $root) { $parentProfile = $true }
}
if (-not $move -and $outputPointer -eq $pointer -and -not $relocate) { exit 0 }

$destination = $source
if ($move) {
    $destination = "$Profile-Data-$([Guid]::NewGuid().ToString('N'))"
}
foreach ($root in $roots) {
    if ((Test-Within $root $outputPointer) -or (Test-Within ([IO.Path]::GetDirectoryName($outputPointer)) $root) -or
        (Test-Within $root $destination) -or
        (Test-Within $destination $root)) { throw 'No safe profile location' }
}
if ($move) {
    if (Test-Within $source $destination) { throw 'Cannot nest the new profile' }
    [void][IO.Directory]::CreateDirectory($destination)
    # For profiles above the installation, copy only known data (the source
    # could even be a drive root). Otherwise retain unknown user files too.
    $data = @('recent-projects.json','window-state.json','update-state.json','version-data.json',
        'logs','minecraft','bedrock-ui','bedrock-vanilla','updates','Local State','Preferences',
        'Secure Preferences','Local Storage','Session Storage','IndexedDB','WebStorage',
        'Network','Dictionaries','databases','File System','Extension State','Shared Dictionary')
    $runtime = @('locales','resources','LingHue.exe','Uninstall LingHue.exe','icudtl.dat',
        'LICENSE.electron.txt','LICENSES.chromium.html','vk_swiftshader_icd.json',
        'snapshot_blob.bin','v8_context_snapshot.bin','resources.pak','chrome_100_percent.pak',
        'chrome_200_percent.pak','d3dcompiler_47.dll','dxcompiler.dll','dxil.dll','electron_wer.dll',
        'ffmpeg.dll','libEGL.dll','libGLESv2.dll','vk_swiftshader.dll','vulkan-1.dll')
    $skip = @('data-location.json','lockfile','SingletonLock','SingletonCookie','SingletonSocket',
        'Cache','Code Cache','GPUCache','GPUPersistentCache','DawnGraphiteCache','DawnWebGPUCache',
        'GrShaderCache','ShaderCache','blob_storage','Crashpad')
    if ([IO.Directory]::Exists($source)) {
        foreach ($entry in [IO.DirectoryInfo]::new($source).EnumerateFileSystemInfos()) {
            if ($entry.Name -in $skip -or ($mixed -and $entry.Name -in $runtime)) { continue }
            if ($parentProfile -and $entry.Name -notin $data) { continue }
            foreach ($root in $roots) {
                if (Test-Within $entry.FullName $root) { throw 'Installation inside profile entry' }
            }
            Copy-ProfileEntry $entry $destination
        }
        $recent = [IO.Path]::Combine($destination, 'recent-projects.json')
        if ([IO.File]::Exists($recent)) {
            $homeData = [IO.File]::ReadAllText($recent) | ConvertFrom-Json
            $changed = $false
            foreach ($item in $homeData.recents) {
                if (-not $item.path) { continue }
                $project = Get-NormalPath $item.path
                if (Test-Within $source $project) {
                    $newPath = $destination + $project.Substring($source.Length)
                    if ([IO.Directory]::Exists($newPath)) {
                        $item.path = $newPath
                        $changed = $true
                    }
                }
            }
            if ($changed) {
                [IO.File]::WriteAllText($recent, ($homeData | ConvertTo-Json -Depth 32), [Text.UTF8Encoding]::new($false))
            }
        }
    } elseif ($source -ne $Profile -or [IO.File]::Exists($pointer)) {
        throw 'Cannot read the configured profile'
    }
}

if ($relocate) {
    # An old client may have launched this very installer from its updates
    # subdirectory. Hand off to the identical, newly copied file before removal.
    $name = [IO.Path]::GetFileName($Installer)
    $copy = [IO.Path]::Combine($destination, 'updates', $name)
    if (-not $move -or [IO.Path]::GetDirectoryName($Installer) -ne "$source\updates" -or
        $name -notmatch '^LingHue-[a-z0-9._-]+\.exe$' -or
        (Get-InstallerDigest $Installer) -ne (Get-InstallerDigest $copy)) {
        throw 'Run the installer from outside the installation folder'
    }
    [IO.File]::WriteAllLines("$PSScriptRoot\relocated.ini", @('[update]', "path=$copy"), [Text.Encoding]::Unicode)
}

# Publish only after every copy succeeds. Never overwrite a pre-existing
# profile, and never delete the source from this script.
[void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($outputPointer))
$temp = "$outputPointer.$([Guid]::NewGuid()).tmp"
$json = @{ dataDir = $destination; updatedAt = [DateTime]::UtcNow.ToString('o') } | ConvertTo-Json
[IO.File]::WriteAllText($temp, $json, [Text.UTF8Encoding]::new($false))
if ([IO.File]::Exists($outputPointer)) {
    [IO.File]::Replace($temp, $outputPointer, "$temp.previous")
} else {
    [IO.File]::Move($temp, $outputPointer)
}
