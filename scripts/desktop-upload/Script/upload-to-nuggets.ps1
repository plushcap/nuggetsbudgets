# Copies the documents in the folder that holds this script's own ("Nuggets Uploads", with
# Script, Receipts, Accounts and so on in it) to the Nuggets documents library. One way only: it
# never moves, changes or deletes a file here, nor replaces or deletes a document there.
# README.txt says how to use it. It needs nothing but the PowerShell Windows comes with (5.1),
# and calls only the API an access token reaches (Settings > MCP Access, level 2).
#
#   Upload to Nuggets.cmd          runs it in a window that stays open
#   -Preview                       says what a run would do, and sends, saves and makes nothing
#   -Resend                        asks which files deleted in Nuggets to send again, then runs
#   -NewToken                      asks for the address and the token again
#   -Schedule On | Off             a Windows task that runs it every 15 minutes, or none
#   -Unattended                    what that task runs: no window, no questions
#
# Exit codes: 0 done, 1 this run found files it didn't upload and says why, 2 it needs an address
# and a token, 3 Nuggets couldn't be reached or refused, or Settings.txt can't be read, 4 it is
# running already.
#
# Keep this file ASCII: Windows PowerShell reads a script with no BOM in the machine's code page.
[CmdletBinding()]
param(
    [switch]$Unattended,
    [switch]$Preview,
    [switch]$Resend,
    [switch]$NewToken,
    [ValidateSet('On', 'Off')][string]$Schedule,
    [string]$Root,
    [string]$SettingsFolder = (Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'NuggetsUpload')
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'
# Not as param()'s default: Windows PowerShell may not have set $PSScriptRoot yet there. As a full
# path: "Turn on.cmd" names this file through its own folder and "..".
$Here = [IO.Path]::GetFullPath($PSScriptRoot)
if (-not $Root) { $Root = Split-Path -Parent $Here }
Add-Type -AssemblyName System.Net.Http
# Windows PowerShell on an older .NET offers TLS 1.0 only, unless told. 0 leaves it to Windows, which is better.
if ([Net.ServicePointManager]::SecurityProtocol -ne 0) { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 }

# One for each person who signs in to this computer: Windows keeps everyone's tasks in one list.
$TaskName = "Upload to Nuggets ($env:USERNAME)"
# The server's own limits (uploadChecks.ts), checked here first so a file it would refuse isn't sent.
$MaxBytes = 5MB
$Extensions = '.pdf', '.doc', '.docx', '.jpg', '.jpeg', '.png', '.xls', '.xlsx'
# What a browser names a file it is still downloading.
$Unfinished = '.crdownload', '.part', '.partial', '.download', '.tmp'

$LogFile = Join-Path $Here 'Upload log.txt'
$AttentionFile = Join-Path $Root 'UPLOADS STOPPED - read me.txt'
# What in $Root is never uploaded, whatever Nuggets' folders are called: the script's own, and the
# folders its first version moved files to.
$OwnNames = (Split-Path -Leaf $Here), 'Uploaded', 'Already in Nuggets', 'Failed', (Split-Path -Leaf $AttentionFile)
$ChoicesFile = Join-Path $Here 'Settings.txt'
$SettingsFile = Join-Path $SettingsFolder 'settings.json'
$SentFile = Join-Path $SettingsFolder 'sent.json'
$RecordsFile = Join-Path $SettingsFolder 'files.csv'
$WhereFile = Join-Path $SettingsFolder 'nuggets.json'
$RootsFile = Join-Path $SettingsFolder 'locations.json'
$PlacesFile = Join-Path $SettingsFolder 'folders.json'
$Utf8 = New-Object System.Text.UTF8Encoding($false)

# --- Problems -----------------------------------------------------------------

# Stop what is being done, as one of: SignIn (the address or the token), Unreachable, Refused
# (this file or folder won't be taken), Later (this file waits for the next run), Settings
# (Settings.txt can't be followed, or this folder needs a person's yes).
function Stop-As([string]$Kind, [string]$Message) {
    $problem = New-Object System.Exception($Message)
    $problem.Data['Kind'] = $Kind
    throw $problem
}

function Get-Kind($ErrorRecord) { [string]$ErrorRecord.Exception.Data['Kind'] }

# --- Text, files --------------------------------------------------------------

function Write-Log([string]$Text) {
    if ($Preview) { return }
    $line = '{0:yyyy-MM-dd HH:mm:ss}  {1}{2}' -f (Get-Date), $Text, [Environment]::NewLine
    # The log open in another program doesn't stop the uploads.
    try { [IO.File]::AppendAllText($LogFile, $line, $Utf8) } catch { Write-Verbose $_.Exception.Message }
}

function Write-Result([string]$What, [string]$Path, [string]$Note, [ConsoleColor]$Colour) {
    Write-Host ('  {0,-14}' -f $What) -ForegroundColor $Colour -NoNewline
    Write-Host $Path -NoNewline
    $suffix = ''
    if ($Note) { $suffix = "  ($Note)" }
    Write-Host $suffix -ForegroundColor DarkGray
    Write-Log ('{0,-14} {1}{2}' -f $What, $Path, $suffix)
}

function Save-Json([string]$Path, $Value) { Save-Text $Path (ConvertTo-Json -InputObject $Value -Depth 5) }

# Written whole or not at all: beside the file first, then over it. A preview saves nothing but the
# address and the token it asked for.
function Save-Text([string]$Path, [string]$Text) {
    if ($Preview -and $Path -ne $SettingsFile) { return }
    [void][IO.Directory]::CreateDirectory((Split-Path -Parent $Path))
    $temporary = "$Path.new"
    [IO.File]::WriteAllText($temporary, $Text, $Utf8)
    # [NullString]: PowerShell gives $null to .NET as an empty text, which Replace refuses.
    if ([IO.File]::Exists($Path)) { [IO.File]::Replace($temporary, $Path, [NullString]::Value) } else { [IO.File]::Move($temporary, $Path) }
}

function Read-Saved([string]$Path) {
    try { [IO.File]::ReadAllText($Path) } catch { Stop-As Unreachable "$Path couldn't be opened: $($_.Exception.GetBaseException().Message)" }
}

# A table by path, name or id. Not @{}: Windows PowerShell's takes names that differ only in
# characters nobody sees for the same.
function New-Map { New-Object Collections.Hashtable ([StringComparer]::OrdinalIgnoreCase) }

# A saved table of texts; empty when there is none. One that can't be opened stops the run, since
# starting over would forget what was sent; only one that is spoiled starts over, kept as .bad.
function Read-Map([string]$Path) {
    $map = New-Map
    if (-not [IO.File]::Exists($Path)) { return $map }
    $text = Read-Saved $Path
    try { (ConvertFrom-Json $text).PSObject.Properties | ForEach-Object { $map[$_.Name] = [string]$_.Value } }
    catch {
        Write-Host "  $Path couldn't be read, so it starts over." -ForegroundColor Yellow
        if (-not $Preview) { [IO.File]::Copy($Path, "$Path.bad", $true) }
    }
    $map
}

# A name in Nuggets as Windows can have it: "Home/Auto" is the folder "Home_Auto" here.
function ConvertTo-WindowsName([string]$Name) {
    $safe = ($Name -replace '[<>:"/\\|?*\x00-\x1f]', '_').Trim().TrimEnd('.', ' ')
    if ($safe -match '^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$') { $safe = "_$safe" }
    if ($safe) { $safe } else { '_' }
}

# --- Settings.txt -----------------------------------------------------------------

$DefaultChoices = @'
# Settings for "Upload to Nuggets". Change them in Notepad and save; the next run uses them.
# A line that starts with # is a note.

[Approved account folders]
# Folders in Accounts that no account in Nuggets has the name of. Files in a folder named here are
# uploaded all the same: Nuggets gets a folder of that name in Accounts, linked to no account.
# Only the folder's name, one on each line, such as
#   Old Bank - Savings

[Ignored folders]
# Folders that aren't made on this computer, and whose files aren't uploaded, nor those of the
# folders in them. One on each line, written like these:
Taxes\1099s
Taxes\W2s
Taxes\Tax Returns

[Options]
# yes: also make a folder in Accounts here for each open account that has none in Nuggets yet.
Make account folders = no

'@

# "Taxes/W2s/" and "taxes\W2s" are one folder: /Taxes/W2s, compared without regard to case.
function ConvertTo-FolderPath([string]$Path) {
    @($Path -split '[\\/]' | ForEach-Object { $_.Trim() } | Where-Object { $_ } | ForEach-Object { "/$_" }) -join ''
}

# What Settings.txt says. A line it can't follow stops the run: a folder meant to be ignored
# would be uploaded otherwise.
function Read-Choices {
    $choices = @{ Approved = @(); Ignored = @(); AccountFolders = $false }
    $text = $DefaultChoices
    if ([IO.File]::Exists($ChoicesFile)) {
        # As UTF-8, or as an older Notepad saves it: read as the wrong one, a name with an accent matches nothing.
        try { $text = [IO.File]::ReadAllText($ChoicesFile, (New-Object Text.UTF8Encoding($false, $true))) }
        catch {
            if ($_.Exception.GetBaseException() -isnot [Text.DecoderFallbackException]) { Stop-As Settings "Settings.txt couldn't be opened: $($_.Exception.GetBaseException().Message)" }
            $text = [IO.File]::ReadAllText($ChoicesFile, [Text.Encoding]::Default)
        }
    }
    else { try { Save-Text $ChoicesFile ($DefaultChoices -replace '\r?\n', "`r`n") } catch { Write-Verbose $_.Exception.Message } }
    $section = ''
    $sections = 'Approved account folders', 'Ignored folders', 'Options'
    $seen = @()
    foreach ($line in ($text -split '\r?\n')) {
        $line = $line.Trim()
        if (-not $line -or $line.StartsWith('#')) { continue }
        if ($line -match '^\[(.*)\]$') {
            $section = $Matches[1].Trim()
            $seen += $section
            if ($section -in $sections) { continue }
        } elseif ($section -eq 'Approved account folders' -and $line -notmatch '[\\/]') { $choices.Approved += ConvertTo-WindowsName $line; continue }
        elseif ($section -eq 'Ignored folders') { $choices.Ignored += @((ConvertTo-FolderPath $line).Split('/') | Where-Object { $_ } | ForEach-Object { "/$(ConvertTo-WindowsName $_)" }) -join ''; continue }
        elseif ($section -eq 'Options' -and $line -match '^Make account folders\s*=\s*(yes|no)$') { $choices.AccountFolders = $Matches[1] -eq 'yes'; continue }
        Stop-As Settings "Settings.txt in the Script folder has a line it can't follow: $line"
    }
    foreach ($name in $sections) { if ($name -notin $seen) { Stop-As Settings "Settings.txt in the Script folder has no line [$name]. Put it back, or delete the file: the next run makes a new one" } }
    $choices
}

# What the ignored lines mean in Nuggets: for each folder and account on a line's way, what is left of
# the line below it ('' for the one ignored). A folder's name there can differ from its name here
# ("..1234 Savings", "Savings") and be changed later: each one a line ever meant is remembered, so a
# rename is followed; a move isn't. A line that means nothing, here or there, stops the run: it is most
# likely misspelled, and the folder that was meant would be uploaded. Those Settings.txt starts with
# may be gone.
function Confirm-Choices($Library) {
    $script:IgnoredThere = New-Map
    $keys = @()
    foreach ($path in $script:Choices.Ignored) {
        $line = $path.Substring(1).Replace('/', '\')
        $parents = @($null)
        $means = @()
        $walked = ''
        foreach ($name in $path.Substring(1).Split('/')) {
            $walked = "$walked/$name"
            $key = "ignored:$walked"
            $keys += $key
            $before = @(([string]$Library.Places[$key]).Split(' ') | Where-Object { $_ })
            $accounts = @()
            if ($Library.AccountsFolder -and $Library.AccountsFolder -in $parents) {
                $accounts = @(@(Find-Account $Library $name) + @($Library.Accounts | Where-Object { $_.uuid -in $before }) | Where-Object { $_ } | ForEach-Object { $_.uuid })
            }
            $next = @(foreach ($parent in $parents) {
                $named = @(Find-Folder $Library $parent $name)
                if ($named.Count) { $named } else { Find-Renamed $Library $parent $walked }
                foreach ($uuid in $before) { Get-Folder $Library $uuid | Where-Object { $_.parent_uuid -eq $parent } }
            })
            foreach ($uuid in @($Library.AccountOf.Keys)) { if ($Library.AccountOf[$uuid].uuid -in $accounts) { $next += Get-Folder $Library $uuid } }
            $parents = @($next | Where-Object { $_ } | ForEach-Object { $_.uuid } | Select-Object -Unique)
            $means = @($parents + $accounts)
            foreach ($uuid in $means) {
                if (-not $script:IgnoredThere.ContainsKey($uuid)) { $script:IgnoredThere[$uuid] = @() }
                $script:IgnoredThere[$uuid] += $path.Substring($walked.Length)
            }
            $Library.Places[$key] = @($before + $means | Select-Object -Unique) -join ' '
        }
        if ($means.Count -or $path -in '/Taxes/1099s', '/Taxes/W2s', '/Taxes/Tax Returns' -or [IO.Directory]::Exists((Join-Path $Root $path))) { continue }
        Stop-As Settings "Settings.txt ignores a folder that is neither here nor in Nuggets: $line. Write it like Taxes\W2s, or delete the line"
    }
    foreach ($key in @($Library.Places.Keys | Where-Object { $_ -like 'ignored:*' -and $_ -notin $keys })) { $Library.Places.Remove($key) }
    Save-Json $PlacesFile $Library.Places
    # An ignored folder's name put under the wrong heading would be uploaded.
    $in = Get-Folder $Library $Library.AccountsFolder
    foreach ($name in $script:Choices.Approved) {
        if (-not $in -or -not @(Find-Folder $Library $null $name).Count -or @(Find-Folder $Library $in.uuid $name).Count) { continue }
        if ([IO.Directory]::Exists((Join-Path (Join-Path $Root (ConvertTo-WindowsName $in.name)) $name))) { continue }
        Stop-As Settings "Settings.txt approves '$name' as a folder in Accounts, but it is a folder beside Accounts. To ignore it, put it under [Ignored folders]"
    }
}

# Is this folder or account of Nuggets ignored, or what is in it at $Below ("/2026/Private")?
function Test-IgnoredThere($Uuid, [string]$Below) {
    if ($Uuid) { foreach ($rest in $script:IgnoredThere[$Uuid]) { if ($null -ne $rest -and "$Below/".StartsWith("$rest/", [StringComparison]::OrdinalIgnoreCase)) { return $true } } }
    $false
}

function Test-Ignored([string]$Folder) {
    $path = (ConvertTo-FolderPath $Folder) + '/'
    foreach ($ignored in $script:Choices.Ignored) {
        if ($path.StartsWith("$ignored/", [StringComparison]::OrdinalIgnoreCase)) { return $true }
    }
    $false
}

# --- The address and the token --------------------------------------------------

# The address someone typed or copied, as https://host[:port]: what a browser shows, or the
# address an AI client has (it ends /api/mcp).
function ConvertTo-Address([string]$Text) {
    $text = $Text.Trim()
    if ($text -and $text -notmatch '^[a-z][a-z0-9+.-]*://') { $text = "https://$text" }
    $uri = $null
    if (-not [Uri]::TryCreate($text, [UriKind]::Absolute, [ref]$uri) -or $uri.Scheme -notin 'https', 'http' -or -not $uri.Host) {
        Stop-As SignIn 'Type the address you open Nuggets at, such as https://nuggets.example.com.'
    }
    $uri.GetLeftPart([UriPartial]::Authority)
}

function Get-PlainText([Security.SecureString]$Secret) { (New-Object Net.NetworkCredential('', $Secret)).Password }

# The saved address and token, or null. Windows encrypted the token for this Windows account on
# this computer (DPAPI): nobody else's account, and no other computer, can read it.
function Read-Settings {
    if (-not [IO.File]::Exists($SettingsFile)) { return $null }
    try {
        $saved = ConvertFrom-Json ([IO.File]::ReadAllText($SettingsFile))
        return @{ Address = [string]$saved.address; Token = ConvertTo-SecureString $saved.token }
    } catch {
        return $null
    }
}

function Save-Settings($Settings) {
    Save-Json $SettingsFile @{ address = $Settings.Address; token = (ConvertFrom-SecureString $Settings.Token) }
}

# What the token says of itself; null when it can't be read.
function Get-Claims([Security.SecureString]$Token) {
    try {
        $payload = (Get-PlainText $Token).Split('.')[1].Replace('-', '+').Replace('_', '/')
        $payload = $payload.PadRight($payload.Length + (4 - $payload.Length % 4) % 4, '=')
        ConvertFrom-Json ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($payload)))
    } catch {
        $null
    }
}

# The days left before the token ends; null when it doesn't say.
function Get-TokenDaysLeft([Security.SecureString]$Token) {
    $ends = Get-Field (Get-Claims $Token) 'exp'
    if ($ends) { [Math]::Floor(([DateTimeOffset]::FromUnixTimeSeconds([long]$ends) - [DateTimeOffset]::UtcNow).TotalDays) }
}

# The window that asks for the address and the token, and tries them before it closes. Null when
# it is closed without them. With a saved token, an empty box keeps it: its level may have been
# raised in Nuggets, or the address be what changes.
function Read-SignIn($Saved, [string]$Why) {
    $address = ''
    $tokenText = 'Access &token (in Nuggets: Settings > MCP Access > Create token, level 2)'
    if ($Saved) {
        $address = $Saved.Address
        $tokenText = 'Access &token (leave it empty to keep the one saved here)'
    }
    Add-Type -AssemblyName System.Windows.Forms, System.Drawing
    [Windows.Forms.Application]::EnableVisualStyles()
    $form = New-Object Windows.Forms.Form -Property @{
        Text = 'Upload to Nuggets'; ClientSize = '480,260'; StartPosition = 'CenterScreen'; TopMost = $true
        FormBorderStyle = 'FixedDialog'; MaximizeBox = $false; MinimizeBox = $false; Font = 'Segoe UI, 9'
    }
    $addressLabel = New-Object Windows.Forms.Label -Property @{ Text = 'Nuggets &address (what you open in your browser)'; Location = '16,14'; Size = '448,18' }
    $addressBox = New-Object Windows.Forms.TextBox -Property @{ Text = $address; Location = '16,34'; Size = '448,24' }
    $tokenLabel = New-Object Windows.Forms.Label -Property @{ Text = $tokenText; Location = '16,70'; Size = '448,18' }
    $tokenBox = New-Object Windows.Forms.TextBox -Property @{ Location = '16,90'; Size = '448,24'; UseSystemPasswordChar = $true }
    $message = New-Object Windows.Forms.Label -Property @{ Text = $Why; Location = '16,126'; Size = '448,78'; ForeColor = 'Firebrick' }
    $save = New-Object Windows.Forms.Button -Property @{ Text = '&Save'; Location = '282,216'; Size = '88,28' }
    $cancel = New-Object Windows.Forms.Button -Property @{ Text = 'Cancel'; Location = '376,216'; Size = '88,28'; DialogResult = 'Cancel' }
    $form.Controls.AddRange(@($addressLabel, $addressBox, $tokenLabel, $tokenBox, $message, $save, $cancel))
    $form.AcceptButton = $save
    $form.CancelButton = $cancel
    $answer = @{ Settings = $null }
    $save.Add_Click({
        $message.Text = 'Checking...'
        $form.Refresh()
        try {
            $where = ConvertTo-Address $addressBox.Text
            if ($tokenBox.Text.Trim()) { $token = ConvertTo-SecureString $tokenBox.Text.Trim() -AsPlainText -Force }
            elseif ($Saved) { $token = $Saved.Token }
            else { Stop-As SignIn 'Paste the token Nuggets showed when you created it.' }
            if ($where -like 'http://*' -and -not ([Uri]$where).IsLoopback) {
                $sure = [Windows.Forms.MessageBox]::Show($form, "This address starts with http, not https, so the token and your files cross your network unencrypted. Use it anyway?", 'Upload to Nuggets', 'YesNo', 'Warning', 'Button2')
                if ($sure -ne 'Yes') { $message.Text = 'Type the address that starts with https.'; return }
            }
            $settings = @{ Address = $where; Token = $token }
            Connect-Nuggets $settings
            Test-Access
            $answer.Settings = $settings
            $form.DialogResult = 'OK'
        } catch {
            $message.Text = $_.Exception.Message
        }
    })
    $form.Add_Shown({ $form.Activate(); if ($addressBox.Text) { [void]$tokenBox.Focus() } })
    try { [void]$form.ShowDialog() } finally { $tokenBox.Clear(); $form.Dispose() }
    $answer.Settings
}

# --- The API --------------------------------------------------------------------

$script:Api = $null
$script:IgnoredCount = 0
$script:IgnoredThere = @{}
$script:Unread = @()

function Connect-Nuggets($Settings) {
    if ($script:Api) { $script:Api.Dispose() }
    # Redirects aren't followed, so the token goes to the address given and nowhere else.
    $handler = New-Object Net.Http.HttpClientHandler -Property @{ AllowAutoRedirect = $false; UseCookies = $false }
    $script:Api = New-Object Net.Http.HttpClient($handler) -Property @{ BaseAddress = [Uri]$Settings.Address; Timeout = [TimeSpan]::FromMinutes(5) }
    $script:Api.DefaultRequestHeaders.Authorization = New-Object Net.Http.Headers.AuthenticationHeaderValue('Bearer', (Get-PlainText $Settings.Token))
    # Read again from the Nuggets this is now.
    Clear-Library
}

function Clear-Library {
    $script:Library = $null
    $script:Documents = $null
}

# One call. Answers @{ Status; Body; Reason }, for a status of 2xx or 4xx; what no file can be blamed for
# stops the run (SignIn, Unreachable), and a server error leaves the file for later.
function Invoke-Api([string]$Method, [string]$Path, [string]$Json) {
    for ($try = 1; ; $try++) {
        $request = New-Object Net.Http.HttpRequestMessage((New-Object Net.Http.HttpMethod($Method)), $Path)
        if ($Json) { $request.Content = New-Object Net.Http.StringContent($Json, [Text.Encoding]::UTF8, 'application/json') }
        try {
            $response = $script:Api.SendAsync($request).GetAwaiter().GetResult()
            $text = $response.Content.ReadAsStringAsync().GetAwaiter().GetResult()
        } catch {
            Stop-As Unreachable "Nuggets didn't answer at $($script:Api.BaseAddress): $($_.Exception.GetBaseException().Message)"
        } finally {
            $request.Dispose()
        }
        $status = [int]$response.StatusCode
        if ($status -eq 429 -and $try -le 3) {
            # Its limit is a number of requests in 15 minutes, for this token alone.
            $wait = 60
            if ($response.Headers.RetryAfter -and $response.Headers.RetryAfter.Delta) { $wait = [Math]::Ceiling($response.Headers.RetryAfter.Delta.TotalSeconds) + 1 }
            if ($wait -le 1000) {
                Write-Host "  Nuggets asked for a pause. Going on in $wait seconds..." -ForegroundColor DarkGray
                Start-Sleep -Seconds $wait
                continue
            }
        }
        if ($status -ge 300 -and $status -lt 400) {
            Stop-As SignIn "That address sends you on to $($response.Headers.Location). Use the address Nuggets is really at."
        }
        $body = $null
        try { $body = ConvertFrom-Json $text } catch { $body = $null }
        $reason = Get-Field $body 'message'
        if (-not $reason) { $reason = Get-Field $body 'error' }
        if (-not $reason) { $reason = "Nuggets answered $status." }
        if ($status -eq 401) { Stop-As SignIn "Nuggets didn't accept the token: $reason." }
        if ($status -eq 403) {
            if ((Get-Field $body 'code') -eq 'TOKEN_LEVEL_TOO_LOW') { Stop-As SignIn "The token's access level is too low. Set it to level 2 in Nuggets (Settings > MCP Access)." }
            # Nuggets always gives a code; a firewall in front of it, which may dislike one file, doesn't.
            if (Get-Field $body 'code') { Stop-As SignIn "Nuggets refused the token: $reason" }
            Stop-As Unreachable "something in front of Nuggets refused it (status $status)"
        }
        # Before the check for an answer that isn't Nuggets': a proxy in front of it may refuse the size itself.
        if ($status -eq 413) {
            if (Get-Field $body 'code') { Stop-As Refused 'Nuggets says it is too large' }
            Stop-As Later 'something in front of Nuggets says it is too large'
        }
        if ($status -eq 429 -or $status -in 502, 503, 504) { Stop-As Unreachable "Nuggets can't answer now: $reason" }
        if ($status -ge 500 -or $status -in 408, 425) { Stop-As Later $reason }
        if ($null -eq $body -and $Method -eq 'POST') {
            if ($status -lt 300) { Stop-As Later "Nuggets' answer was cut short" }
            # It may be Nuggets starting again, or this one file: Invoke-File finds out which.
            Stop-As Unreachable "something in front of Nuggets refused it (status $status)"
        }
        if ($null -eq $body) { Stop-As SignIn "Something else than Nuggets answers at $($script:Api.BaseAddress) (status $status)." }
        return @{ Status = $status; Body = $body; Reason = $reason }
    }
}

# A field of an answer, or null: strict mode refuses one that isn't there.
function Get-Field($Object, [string]$Name) {
    if ($Object -isnot [Management.Automation.PSCustomObject]) { return $null }
    $field = $Object.PSObject.Properties[$Name]
    if ($field) { $field.Value }
}

# A call that is refused (4xx) refuses the file; but a folder or a record that went or changed
# since the library was read (404, 409) only makes it wait, and the library is read again.
function Get-Answer([string]$Method, [string]$Path, [string]$Json) {
    if ($Preview -and $Method -ne 'GET') { throw 'A preview tried to change something in Nuggets.' }
    $answer = Invoke-Api $Method $Path $Json
    if ($answer.Status -in 404, 409) { Clear-Library; Stop-As Later $answer.Reason }
    if ($answer.Status -ge 400) { Stop-As Refused $answer.Reason }
    $answer.Body
}

# The token reads the library and may add to it. The second call has no file in it, so it adds
# nothing: a token of level 2 is told so (400), one of level 1 is refused (SignIn).
function Test-Access {
    $answer = Invoke-Api GET '/api/documents/folders'
    if ($null -eq (Get-Field $answer.Body 'folders')) { Stop-As SignIn "That address didn't answer as Nuggets does (status $($answer.Status))." }
    [void](Invoke-Api POST '/api/documents/base64' '{}')
}

# Every document of the library, read once a run, 200 to a call: what each file is compared with,
# so no file needs a call of its own.
# @{ ByUuid; ByName ("<folder's uuid>/<file name>" to its documents); At (when it was read) }
function Get-Documents {
    if ($script:Documents) { return $script:Documents }
    for ($try = 1; ; $try++) {
        $found = @{ ByUuid = New-Map; ByName = New-Map; At = [DateTimeOffset]::UtcNow }
        for ($page = 1; ; $page++) {
            $answer = Get-Answer GET "/api/documents?limit=200&page=$page"
            foreach ($document in $answer.documents) { if (-not $found.ByUuid.ContainsKey($document.uuid)) { Add-Document $found $document } }
            if ($page * 200 -ge $answer.total) { break }
        }
        # One added or deleted between two pages moves the others along, and one could be missed.
        if ($found.ByUuid.Count -eq $answer.total) { break }
        if ($try -eq 3) { Stop-As Unreachable "The documents in Nuggets keep changing while they are read. Try again in a minute" }
    }
    $script:Documents = $found
    $found
}

function Get-NameKey($Folder, [string]$Name) { "$(Get-Field $Folder 'uuid')/$($Name.Trim())" }

function Add-Document($Documents, $Document) {
    $Documents.ByUuid[$Document.uuid] = $Document
    # By the name it came with, and the one it was given in Nuggets, which is what people see there.
    foreach ($name in @($Document.original_filename, $Document.name | Sort-Object -Unique)) {
        $key = "$(Get-Field $Document 'folder_uuid')/$name"
        if (-not $Documents.ByName.ContainsKey($key)) { $Documents.ByName[$key] = @() }
        $Documents.ByName[$key] += $Document
    }
}

# --- The library's folders and accounts -------------------------------------------

# Read once a run: the folders, the accounts, and which folder in Accounts is which account's.
function Get-Library {
    if ($script:Library) { return $script:Library }
    $folders = New-Object Collections.ArrayList
    foreach ($folder in (Get-Answer GET '/api/documents/folders').folders) { [void]$folders.Add($folder) }
    $library = @{ Folders = $folders; Accounts = @((Get-Answer GET '/api/accounts?include_hidden=true&exclude_closed=false').accounts); AccountOf = @{}; Ambiguous = @{}; Resolved = New-Map }
    # Kept from run to run, so a folder or an account renamed in Nuggets is still found: which folder
    # each folder of $Root was made for ("/Receipts"), and whose account a folder is (its uuid).
    $library.Places = Read-Map $PlacesFile
    $library.AccountsFolder = Get-Field ($folders | Where-Object { $_.default_key -eq 'accounts' } | Select-Object -First 1) 'uuid'
    if ($library.AccountsFolder) { Find-AccountFolders $library }
    # Kept only when all of it was read.
    $script:Library = $library
    $library
}

# A folder's name has at most 100 characters in Nuggets, which cuts a longer one.
function Limit-Name([string]$Name) { $Name.Substring(0, [Math]::Min(100, $Name.Length)) }

# The name Nuggets gives an account's own folder (recordFolders.ts): a folder of that name is
# taken as the account's by its next upload in Nuggets too.
function Get-AccountFolderName($Account) {
    $number = ([string](Get-Field $Account 'account_number')) -replace '[\s\u200B-\u200D\u2060\uFEFF-]+', ''
    if (-not $number) { return Limit-Name $Account.name }
    $tail = $number.Substring([Math]::Max(0, $number.Length - 4))
    if ($tail.Length -eq 4 -and $Account.name.TrimEnd() -match "(^|[^\p{L}\p{N}])$([regex]::Escape($tail))\)?$") { return Limit-Name $Account.name }
    Limit-Name ('{0}{0}{1} {2}' -f [char]0x2022, $tail, $Account.name)
}

# Which account each folder in Accounts is: the one it was before; else by its name; else the account whose documents are the
# only ones in it, if one's name is part of the other's ("Fidelity - 401K", "Retirement Fidelity -
# 401K"), and no other account's too. Documents alone aren't enough: "Summaries" may hold one
# account's so far. A folder approved in Settings.txt is an account's only by its name.
function Find-AccountFolders($Library) {
    foreach ($folder in $Library.Folders) {
        if (-not $Library.Places.ContainsKey($folder.uuid) -or (ConvertTo-WindowsName $folder.name) -in $script:Choices.Approved) { continue }
        $its = @($Library.Accounts | Where-Object { $_.uuid -eq $Library.Places[$folder.uuid] })
        if ($its.Count) { $Library.AccountOf[$folder.uuid] = $its[0] }
    }
    $own = @($Library.Folders | Where-Object { $_.parent_uuid -eq $Library.AccountsFolder })
    # The accounts that the documents in each folder are linked to.
    $owners = @{}
    foreach ($document in (Get-Documents).ByUuid.Values) {
        $links = @($document.links | Where-Object { $_.kind -eq 'account' })
        if (-not $links.Count) { continue }
        $at = Get-Folder $Library $document.folder_uuid
        while ($at -and $at.parent_uuid -ne $Library.AccountsFolder) { $at = Get-Folder $Library $at.parent_uuid }
        if (-not $at) { continue }
        if (-not $owners.ContainsKey($at.uuid)) { $owners[$at.uuid] = @{} }
        foreach ($link in $links) { $owners[$at.uuid][$link.record_uuid] = $true }
    }
    foreach ($folder in $own) {
        $named = @(Find-Account $Library (ConvertTo-WindowsName $folder.name))
        $was = $Library.AccountOf[$folder.uuid]
        # Named for more than one; or it was one account's, or holds only another's documents, and an
        # account made since has the name now: whose folder it is, is for a person to say.
        if ($named.Count -gt 1 -or ($named.Count -and $was -and $named[0].uuid -ne $was.uuid) -or
            ($named.Count -and -not $was -and $owners.ContainsKey($folder.uuid) -and -not $owners[$folder.uuid].ContainsKey($named[0].uuid))) { $Library.Ambiguous[$folder.uuid] = $true }
        elseif ($named.Count) { $Library.AccountOf[$folder.uuid] = $named[0] }
    }
    $unnamed = @($own | Where-Object { -not $Library.AccountOf.ContainsKey($_.uuid) -and -not $Library.Ambiguous.ContainsKey($_.uuid) -and (ConvertTo-WindowsName $_.name) -notin $script:Choices.Approved })
    foreach ($folder in $unnamed) {
        if (-not $owners.ContainsKey($folder.uuid) -or $owners[$folder.uuid].Count -ne 1) { continue }
        $account = @($Library.Accounts | Where-Object { $owners[$folder.uuid].ContainsKey($_.uuid) })
        if (-not $account.Count) { continue }
        $names = $folder.name.ToLowerInvariant(), $account[0].name.ToLowerInvariant()
        if (-not ($names[0].Contains($names[1]) -or $names[1].Contains($names[0]))) { continue }
        # "Chase" says nothing of which account at Chase it is.
        if (@($Library.Accounts | Where-Object { $_.name.ToLowerInvariant().Contains($names[0]) }).Count -gt 1) { continue }
        if ($account[0].uuid -notin @($Library.AccountOf.Values | ForEach-Object { $_.uuid })) { $Library.AccountOf[$folder.uuid] = $account[0] }
    }
}

# Was this path the folder of another account than this in an earlier run? An account may be closed
# and another opened with its name: the files here may be of either.
function Test-OtherAccount($Library, [string]$Path, $Account) {
    $before = $Library.Places[$Path]
    $Account -and $before -and $Library.Places[$before] -and $Library.Places[$before] -ne $Account.uuid
}

function Get-Folder($Library, $Uuid) {
    if ($Uuid) { foreach ($folder in $Library.Folders) { if ($folder.uuid -eq $Uuid) { return $folder } } }
}

# The folders in $ParentUuid (null: at the top) that are called $Name on this computer.
function Find-Folder($Library, $ParentUuid, [string]$Name) {
    $Library.Folders | Where-Object { $_.parent_uuid -eq $ParentUuid -and (ConvertTo-WindowsName $_.name) -eq $Name }
}

# The folder that $Path of $Root was made for, renamed in Nuggets since but still in $ParentUuid.
function Find-Renamed($Library, $ParentUuid, [string]$Path) {
    Get-Folder $Library $Library.Places[$Path] | Where-Object { $_ -and $_.parent_uuid -eq $ParentUuid }
}

# A folder Nuggets hasn't yet. It is made there by New-Folder, once a file is to go in it, so none
# is made for a file that isn't sent, or in a preview.
function Add-Folder($Library, [string]$Name, $ParentUuid) {
    # Nuggets' own limits (documents.ts), so that a preview says it too.
    if ($Name.Length -gt 100) { Stop-As Later "the folder name '$Name' is longer than the 100 characters Nuggets takes" }
    $deep = 1
    for ($above = Get-Folder $Library $ParentUuid; $above; $above = Get-Folder $Library $above.parent_uuid) { $deep++ }
    if ($deep -gt 5) { Stop-As Later "Nuggets has folders 5 deep at most, so none for '$Name'. Put the file nearer the top" }
    $folder = [pscustomobject]@{ uuid = "new $([Guid]::NewGuid())"; parent_uuid = $ParentUuid; name = $Name; default_key = $null; problem = '' }
    [void]$Library.Folders.Add($folder)
    $folder
}

function New-Folder($Library, $Folder) {
    if (-not $Folder -or $Folder.uuid -notlike 'new *') { return }
    New-Folder $Library (Get-Folder $Library $Folder.parent_uuid)
    # Refused once (too deep, say) is refused for its other files too. It is the folder that is, not the file.
    if ($Folder.problem) { Stop-As Later $Folder.problem }
    try { $made = Get-Answer POST '/api/documents/folders' (ConvertTo-Json -InputObject @{ name = $Folder.name; parent_uuid = $Folder.parent_uuid }) }
    catch {
        if ((Get-Kind $_) -ne 'Refused') { throw }
        $Folder.problem = "the folder $($Folder.name) couldn't be made in Nuggets: $($_.Exception.Message)"
        Stop-As Later $Folder.problem
    }
    $was = $Folder.uuid
    $Folder.uuid = $made.uuid
    $Folder.name = $made.name
    foreach ($one in $Library.Folders) { if ($one.parent_uuid -eq $was) { $one.parent_uuid = $made.uuid } }
    if ($Library.AccountOf.ContainsKey($was)) {
        $Library.AccountOf[$made.uuid] = $Library.AccountOf[$was]
        $Library.AccountOf.Remove($was)
    }
}

# The accounts a folder's name means. An open one is meant before a closed or hidden one of its name.
function Find-Account($Library, [string]$Name) {
    $named = @($Library.Accounts | Where-Object { (ConvertTo-WindowsName $_.name) -eq $Name -or (ConvertTo-WindowsName (Get-AccountFolderName $_)) -eq $Name })
    $open = @($named | Where-Object { -not $_.hide_account -and -not $_.close_account })
    if ($open.Count) { $open } else { $named }
}

# Where a file of $Root's subfolder $Path goes: @{ Folder (null is the library's top); Account }.
# Inside one of the library's folders, a folder Nuggets hasn't is made, but for one straight in
# Accounts, Bills or RSUs, whose folders are each an account's, a budget item's or a stock grant's:
# a file there waits (Later) until the folder's name is put right, or approved in Settings.txt.
function Resolve-Place([string]$Path) {
    $library = Get-Library
    if ($library.Resolved.ContainsKey($Path)) { return $library.Resolved[$Path] }
    $at = $null
    $account = $null
    $walked = ''
    $whole = ConvertTo-FolderPath $Path
    foreach ($part in ($Path -split '[\\/]' | Where-Object { $_ })) {
        $name = $part.Trim()
        $walked = "$walked/$name"
        $parent = Get-Field $at 'uuid'
        $inAccounts = $parent -and $parent -eq $library.AccountsFolder
        $next = @(Find-Folder $library $parent $name)
        if ($next.Count -gt 1) { Stop-As Later "Nuggets has more than one folder that could be '$name'" }
        $named = @(if (-not $next.Count -and $inAccounts) { Find-Account $library $name })
        if ($named.Count -gt 1) { Stop-As Later "Nuggets has more than one account named '$name'" }
        if ($named.Count) {
            $its = @($library.AccountOf.Keys | Where-Object { $library.AccountOf[$_].uuid -eq $named[0].uuid })
            if ($its.Count) { $next = @(Get-Folder $library $its[0]) }
            else {
                $next = @(Add-Folder $library (Get-AccountFolderName $named[0]) $parent)
                $library.AccountOf[$next[0].uuid] = $named[0]
            }
        }
        if (-not $next.Count) { $next = @(Find-Renamed $library $parent $walked) }
        if (-not $next.Count -and $inAccounts -and $name -notin $script:Choices.Approved) { Stop-As Later "Nuggets has no account named '$name', and Settings.txt doesn't approve it" }
        if (-not $next.Count) {
            if (-not $at) { Stop-As Later "Nuggets has no folder '$name'" }
            if ( $at.default_key -in 'bills', 'rsus') { Stop-As Later "Nuggets has no folder '$name' in $($at.name)" }
            $next = @(Add-Folder $library $name $parent)
        }
        $at = $next[0]
        if ($library.Ambiguous.ContainsKey($at.uuid)) { Stop-As Later "the folder '$name' could be for more than one account; rename it in Nuggets, or use another account folder" }
        if ($library.AccountOf.ContainsKey($at.uuid)) { $account = $library.AccountOf[$at.uuid] }
        $below = $whole.Substring($walked.Length)
        if ((Test-IgnoredThere $at.uuid $below) -or ($inAccounts -and (Test-IgnoredThere (Get-Field $account 'uuid') $below))) { Stop-As Later 'Settings.txt ignores this folder, by a name it has or had' }
        if ($inAccounts -and (Test-OtherAccount $library $walked $account)) {
            $use = ConvertTo-WindowsName (Get-AccountFolderName $account)
            if ($use -eq $name) { Stop-As Later "'$name' was another account's folder before. Give one of the two accounts another name in Nuggets, and use a folder of that name" }
            Stop-As Later "'$name' was another account's folder before. Put files for the account that has the name now in a folder named '$use'"
        }
    }
    $library.Resolved[$Path] = @{ Folder = $at; Account = $account }
    $library.Resolved[$Path]
}

# What the computer calls an account: its name, with its number only where another has the same one.
function Get-AccountLocalName($Library, $Account) {
    $name = ConvertTo-WindowsName $Account.name
    $named = @(Find-Account $Library $name)
    if ($named.Count -eq 1 -and $named[0].uuid -eq $Account.uuid) { $name } else { ConvertTo-WindowsName (Get-AccountFolderName $Account) }
}

# What the computer calls a folder: its name, but for an account's own, which is called as the account
# is, so the folder here stays the same once Nuggets has made the account's.
function Get-LocalName($Library, $Folder) {
    if ($Library.AccountOf.ContainsKey($Folder.uuid)) {
        $account = $Library.AccountOf[$Folder.uuid]
        if ($Folder.name -eq (Get-AccountFolderName $account)) { return Get-AccountLocalName $Library $account }
    }
    ConvertTo-WindowsName $Folder.name
}

# Make the library's folders here, but for the ignored ones, and one for each open account if
# Settings.txt asks for them.
function Sync-Folders {
    $library = Get-Library
    # One that can't be made (its path is too long, or a file has its name) doesn't stop the others.
    function Add-Here([string]$Path) {
        try { [void][IO.Directory]::CreateDirectory((Join-Path $Root $Path)); $true }
        catch { Write-Host "  The folder $Path couldn't be made: $($_.Exception.GetBaseException().Message)" -ForegroundColor Yellow; $false }
    }
    function Add-Below($ParentUuid, [string]$Path) {
        foreach ($folder in @($library.Folders | Where-Object { $_.parent_uuid -eq $ParentUuid })) {
            $name = Get-LocalName $library $folder
            if (-not $Path -and $name -in $OwnNames) { continue }
            $here = "$Path/$name"
            $other = Test-OtherAccount $library $here $library.AccountOf[$folder.uuid]
            if ($other) { $here = "$Path/$(ConvertTo-WindowsName $folder.name)" }
            if ((Test-Ignored $here) -or (Test-IgnoredThere $folder.uuid '')) { continue }
            if (-not (Add-Here $here)) { continue }
            if (-not (Test-OtherAccount $library $here $library.AccountOf[$folder.uuid])) { $library.Places[$here] = $folder.uuid }
            Add-Below $folder.uuid $here
            if ($folder.uuid -ne $library.AccountsFolder -or -not $script:Choices.AccountFolders) { continue }
            $have = @($library.AccountOf.Values | ForEach-Object { $_.uuid })
            foreach ($account in $library.Accounts) {
                if ($account.hide_account -or $account.close_account -or $account.uuid -in $have -or (Test-IgnoredThere $account.uuid '')) { continue }
                # Not $path: that is this function's own $Path, as PowerShell reads names without case.
                $its = "$here/$(Get-AccountLocalName $library $account)"
                if (-not (Test-Ignored $its)) { [void](Add-Here $its) }
            }
        }
    }
    Add-Below $null ''
    Save-Places $library
}

# With the folders that files went to in this run, some of which it made.
function Save-Places($Library) {
    foreach ($uuid in $Library.AccountOf.Keys) { if ($uuid -notlike 'new *') { $Library.Places[$uuid] = $Library.AccountOf[$uuid].uuid } }
    foreach ($path in $Library.Resolved.Keys) {
        $folder = $Library.Resolved[$path].Folder
        if ($folder -and $folder.uuid -notlike 'new *') { $Library.Places[(ConvertTo-FolderPath $path)] = $folder.uuid }
    }
    Save-Json $PlacesFile $Library.Places
}

# --- Files -----------------------------------------------------------------------

# The whole file, or Later while another program is writing it.
function Read-File($File) {
    try { , [IO.File]::ReadAllBytes($File.FullName) } catch { Stop-As Later "it couldn't be read: $($_.Exception.GetBaseException().Message)" }
}

# Two things are kept from run to run, both in the settings folder.
#   sent.json: each content ever sent, by the SHA-256 of its bytes: its document's uuid, or, from
#     just before it is sent until the answer, "sending", the time, and the folder and name it got.
#   files.csv: each file here, by its path in $Root: its size, time and SHA-256 when it was last
#     looked at, the document it is or was, and what came of it. A file that hasn't changed since is
#     neither read nor asked about again.
$RecordFields = 'path', 'size', 'modified', 'sha256', 'document', 'result', 'note', 'at'
# The results that stand until the file changes. The other two are looked at in every run:
# Different (the document in its way may be gone), which costs no call, and Left (it waits).
$Settled = 'Uploaded', 'Already there', 'Deleted', 'Refused'
# Saved with the file, and compared in the next run to tell what is new.
$DeletedNote = 'deleted in Nuggets, so not uploaded again'

function Read-Records {
    $records = New-Map
    $script:FoundAs = New-Map
    if (-not [IO.File]::Exists($RecordsFile)) { return $records }
    $text = Read-Saved $RecordsFile
    if (-not $text.Trim()) { return $records }
    $rows = @(ConvertFrom-Csv $text)
    # Spoiled, or saved by another program in its own way: every file is only looked at again.
    if ($rows.Count -and @($RecordFields | Where-Object { -not $rows[0].PSObject.Properties[$_] }).Count) { return $records }
    foreach ($row in $rows) { $records[$row.path] = $row; Add-Found $row }
    $records
}

function Save-Records($Records) {
    $rows = @($Records.Values | Sort-Object { $_.path } | Select-Object $RecordFields | ConvertTo-Csv -NoTypeInformation)
    # It can be open in Excel. What was sent is in sent.json all the same.
    try { Save-Text $RecordsFile ($rows -join "`r`n") } catch { Write-Host "  $RecordsFile couldn't be saved: $($_.Exception.GetBaseException().Message)" -ForegroundColor Yellow }
}

# The records are of one ledger of one Nuggets. With a token for another ledger, or the address of
# another Nuggets, everything sent would seem deleted there, so they are set aside for that one. Another address may also be another way to the same Nuggets: then it has a document that was
# sent or a folder that was used.
function Select-Records($Settings) {
    $where = @{ address = $Settings.Address; ledger = [string](Get-Field (Get-Claims $Settings.Token) 'tenantId') }
    $was = Read-Map $WhereFile
    if ($was.Count -and ($was.address -ne $where.address -or $was.ledger -ne $where.ledger)) {
        $known = @((Read-Map $SentFile).Values) + @((Read-Records).Values | ForEach-Object { $_.document }) | Where-Object { $_ -and $_ -notlike 'sending *' }
        $known = @($known) + @((Read-Map $PlacesFile).Values) | Where-Object { $_ }
        $here = (Get-Documents).ByUuid
        if (@($known).Count -and -not @($known | Where-Object { $here.ContainsKey($_) -or (Get-Folder (Get-Library) $_) }).Count) {
            Write-Host '  This is another Nuggets, or another ledger, than before: nothing sent to the other one counts here.' -ForegroundColor Yellow
            # Each has its own records, found again on the way back.
            $aside = foreach ($one in $was, $where) { Join-Path $SettingsFolder (ConvertTo-WindowsName "$($one.ledger) at $($one.address)") }
            foreach ($name in 'SentFile', 'RecordsFile', 'PlacesFile') {
                $path = Get-Variable $name -ValueOnly
                $kept, $its = $aside | ForEach-Object { Join-Path $_ (Split-Path -Leaf $path) }
                if ($Preview) { Set-Variable $name $its -Scope Script; continue }
                [void][IO.Directory]::CreateDirectory($aside[0])
                [IO.File]::Delete($kept)
                if ([IO.File]::Exists($path)) { [IO.File]::Move($path, $kept) }
                if ([IO.File]::Exists($its)) { [IO.File]::Move($its, $path) }
            }
            # What is here was meant for the other one: ask before any of it goes to this one.
            $roots = Read-Map $RootsFile
            $roots.Remove($Root)
            Save-Json $RootsFile $roots
            Clear-Library
        }
    }
    Save-Json $WhereFile $where
}

function Get-Stamp($File) { $File.LastWriteTimeUtc.ToString('o') }

# Which document each content was found to be, but not sent by this script, so that a copy, or the
# file under another name, is known too: by the SHA-256, from files.csv. A picture that may be
# another one isn't kept: under another name it is uploaded.
$script:FoundAs = New-Map

$UnsureNote = "a picture of this name; it can't tell whether it is another version"
$UnsureDeletedNote = 'a picture of this name was deleted in Nuggets, so not uploaded; if yours is another, give it another name'

function Test-Unsure($Record) { $Record -and $Record.note -and $Record.note.StartsWith('a picture of this name') }
function Get-DeletedNote($Record) { if (Test-Unsure $Record) { $UnsureDeletedNote } else { $DeletedNote } }

function Add-Found($Record) {
    if ($Record.result -notin 'Already there', 'Deleted' -or -not $Record.sha256 -or -not $Record.document) { return }
    if (-not (Test-Unsure $Record)) { $script:FoundAs[$Record.sha256] = $Record.document }
}

function Set-Record($Records, [string]$Path, $File, [string]$Hash, [string]$Document, [string]$Result, [string]$Note) {
    $size = ''
    $modified = ''
    if ($File) { $size = [string]$File.Length; $modified = Get-Stamp $File }
    $Records[$Path] = [pscustomobject]@{ path = $Path; size = $size; modified = $modified; sha256 = $Hash; document = $Document; result = $Result; note = $Note; at = [DateTimeOffset]::UtcNow.ToString('o') }
    Add-Found $Records[$Path]
}

function Test-Unchanged($Record, $File) { $Record -and $Record.size -eq [string]$File.Length -and $Record.modified -eq (Get-Stamp $File) }

# Was the document this file is, or was before it was edited, deleted in Nuggets?
function Test-Gone($Record) { $Record -and $Record.document -and -not (Get-Documents).ByUuid.ContainsKey($Record.document) }

function Save-Sent($Sent, [string]$Hash, $Value) {
    if ($Value) { $Sent[$Hash] = $Value } else { $Sent.Remove($Hash) }
    Save-Json $SentFile $Sent
}

# PowerShell 7 reads a time in JSON as a DateTime, 5.1 as text.
function ConvertTo-Instant($Value) {
    if ($Value -is [DateTime]) { [DateTimeOffset]$Value } else { [DateTimeOffset]::Parse([string]$Value, [Globalization.CultureInfo]::InvariantCulture) }
}

# Nuggets stores a picture without its metadata, so smaller: its size can't tell whether it is the same.
$Pictures = '.jpg', '.jpeg', '.png'

# Is this document this file? Same, Different, or Unsure. Nuggets tells a document's size but not its
# hash, so for one this script didn't send, the size decides.
function Compare-Document($File, [string]$Hash, $Document, $Sent, $Records) {
    if ($Sent[$Hash] -eq $Document.uuid) { return 'Same' }
    if ($Document.uuid -in $Sent.Values) { return 'Different' }
    if ($Document.file_size -eq $File.Length) {
        # Unless a file was found to be it before, by its size, and was edited since to the same size.
        $is = 'Same'
        foreach ($one in $Records.Values) {
            if ($one.document -ne $Document.uuid -or $one.size -ne [string]$File.Length -or $one.result -notin 'Already there', 'Different') { continue }
            if ($one.sha256 -eq $Hash -and $one.result -eq 'Already there') { return 'Same' }
            $is = 'Different'
        }
        return $is
    }
    if ($File.Extension -in $Pictures) { 'Unsure' } else { 'Different' }
}

# What Nuggets has of a file already: @{ Is; Document }, where Is is Same, Different, Unsure,
# Deleted (it was there, and was deleted there) or empty, for a file that can be sent.
function Find-Earlier($File, [string]$Hash, $Place, $Sent, $Records, $Record) {
    $key = Get-NameKey $Place.Folder $File.Name
    $known = [string]$Sent[$Hash]
    if ($known -like 'sending *') {
        # The answer never came (the connection or the computer stopped), for this file or a copy of
        # it: it is the one of its name that Nuggets got since, in its folder or, moved there, in
        # another; ten minutes allow for two clocks.
        $parts = $known.Split(' ', 3)
        $since = ConvertTo-Instant $parts[1]
        $sentAs = $key
        if ($parts.Count -gt 2) { $sentAs = $parts[2] }
        # Sent in this same run, after the documents were read.
        if ($since -ge (Get-Documents).At) { $script:Documents = $null }
        $name = $sentAs.Substring($sentAs.IndexOf('/') + 1)
        $among = @((Get-Documents).ByName[$sentAs])
        # A picture's size can't tell it from another of its name elsewhere, such as "image.jpg".
        if ($File.Extension -notin $Pictures) { $among += @((Get-Documents).ByUuid.Values) }
        $its = @($among | Where-Object { $_ -and $_.original_filename -eq $name -and (ConvertTo-Instant $_.created_at) -ge $since.AddMinutes(-10) -and $_.uuid -notin $Sent.Values -and ($File.Extension -in $Pictures -or $_.file_size -eq $File.Length) })
        $known = ''
        if ($its.Count) { $known = $its[0].uuid }
        Save-Sent $Sent $Hash $known
    }
    if (-not $known) { $known = $script:FoundAs[$Hash] }
    $documents = Get-Documents
    if ($known) {
        if ($documents.ByUuid.ContainsKey($known)) { return @{ Is = 'Same'; Document = $documents.ByUuid[$known] } }
        return @{ Is = 'Deleted'; Document = $null }
    }
    # Found to be this one before, and moved in Nuggets since.
    if ($Record -and $Record.result -eq 'Already there' -and $Record.sha256 -eq $Hash -and $Record.document -and $documents.ByUuid.ContainsKey($Record.document)) {
        $is = 'Same'
        if (Test-Unsure $Record) { $is = 'Unsure' }
        return @{ Is = $is; Document = $documents.ByUuid[$Record.document] }
    }
    # Edited since, or never sent because it was there already: once deleted, it isn't brought back either.
    if (Test-Gone $Record) { return @{ Is = 'Deleted'; Document = $null } }
    $first = $null
    foreach ($document in @($documents.ByName[$key] | Where-Object { $_ })) {
        $is = Compare-Document $File $Hash $document $Sent $Records
        if ($is -eq 'Same' -or -not $first) { $first = @{ Is = $is; Document = $document } }
        if ($is -eq 'Same') { break }
    }
    if ($first) { $first } else { @{ Is = ''; Document = $null } }
}

# Are the first bytes those of the kind its name says? As Nuggets checks them (uploadSafety.ts).
function Test-Kind($File, [byte[]]$Bytes) {
    # One character for each byte.
    $first = [Text.Encoding]::GetEncoding(28591).GetString($Bytes, 0, [Math]::Min(1024, $Bytes.Length))
    if ($File.Extension -eq '.pdf') { return $first.Contains('%PDF-') }
    $starts = switch ($File.Extension) {
        { $_ -in '.jpg', '.jpeg' } { 0xFF, 0xD8, 0xFF }
        '.png' { 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A }
        { $_ -in '.docx', '.xlsx' } { 0x50, 0x4B, 0x03, 0x04 }
        default { 0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1 }
    }
    $first.StartsWith(-join [char[]]$starts, [StringComparison]::Ordinal)
}

# Upload one file, or say why not. Answers @{ What; Note; Hash; Document }.
function Send-File($File, [string]$Subfolder, $Sent, $Records, $Record) {
    if ($File.Extension -notin $Extensions) { Stop-As Refused 'not a PDF, Word, Excel, JPG or PNG file' }
    if ($File.Length -gt $MaxBytes) { Stop-As Refused 'larger than 5 MB' }
    # What a download makes before its first byte.
    if ($File.Length -eq 0) { Stop-As Later 'it is empty' }
    $bytes = Read-File $File
    if (-not (Test-Kind $File $bytes)) { Stop-As Refused "its contents aren't those of a $($File.Extension) file" }
    $hash = (Get-FileHash -InputStream (New-Object IO.MemoryStream(, $bytes)) -Algorithm SHA256).Hash
    $place = Resolve-Place $Subfolder
    $earlier = Find-Earlier $File $hash $place $Sent $Records $Record
    $document = $earlier.Document
    $was = ''
    if ($Record) { $was = $Record.document }
    if ($earlier.Is -eq 'Deleted') {
        # Which one it was, so that it is known again once the file is edited.
        $note = $DeletedNote
        if ($Sent[$hash]) { $was = $Sent[$hash] } elseif ($script:FoundAs[$hash]) { $was = $script:FoundAs[$hash] } else { $note = Get-DeletedNote $Record }
        return @{ What = 'Deleted'; Note = $note; Hash = $hash; Document = $was }
    }
    if ($earlier.Is -eq 'Different') {
        return @{ What = 'Different'; Note = 'different version, not uploaded: the folder in Nuggets has a file of this name'; Hash = $hash; Document = $was }
    }
    $answer = @{ What = 'Uploaded'; Note = ''; Hash = $hash; Document = (Get-Field $document 'uuid') }
    $notes = @()
    if ($document) {
        $answer.What = 'Already there'
        if ($earlier.Is -eq 'Unsure') { $notes += $UnsureNote }
        if ($document.name -ne $File.Name) { $notes += "as $($document.name)" }
        $in = Get-Field $document 'folder_uuid'
        if ($in -ne (Get-Field $place.Folder 'uuid')) {
            $folder = Get-Folder (Get-Library) $in
            if ($folder) { $notes += "in the folder $($folder.name)" } else { $notes += 'in no folder' }
        }
    } elseif ($Preview) {
        # As if it had been sent, so that a copy of it further on is seen as one.
        $document = [pscustomobject]@{ uuid = "new $hash"; name = $File.Name; original_filename = $File.Name; file_size = $File.Length; folder_uuid = (Get-Field $place.Folder 'uuid'); links = @() }
    } else {
        New-Folder (Get-Library) $place.Folder
        # The base64 is put in by hand: base64 needs no escaping, and ConvertTo-Json is slow over megabytes.
        $head = (ConvertTo-Json -Compress -InputObject @{ file_name = [string]$File.Name; folder_uuid = (Get-Field $place.Folder 'uuid') }).TrimEnd('}')
        Save-Sent $Sent $hash "sending $([DateTimeOffset]::UtcNow.ToString('o')) $(Get-NameKey $place.Folder $File.Name)"
        try { $body = Get-Answer POST '/api/documents/base64' ($head + ',"content_base64":"' + [Convert]::ToBase64String($bytes) + '"}') }
        catch {
            if ((Get-Kind $_) -eq 'Refused') { Save-Sent $Sent $hash $null }
            throw
        }
        $document = @(Get-Field $body 'documents' | Where-Object { $_ }) | Select-Object -First 1
        if (-not $document) { Stop-As Later "Nuggets' answer wasn't the one expected" }
        # A Nuggets that knows files by their contents answers with the document it has.
        if (Get-Field $document 'already_in_library') { $answer.What = 'Already there'; $notes += "as $($document.name)" }
    }
    if (-not $earlier.Is) {
        # Kept before anything else can fail: the next run then finishes this file, not sends it again.
        Save-Sent $Sent $hash $document.uuid
        $answer.Document = $document.uuid
        Add-Document (Get-Documents) $document
    }
    if ($place.Account -and $earlier.Is -ne 'Unsure') {
        $linked = @($document.links | Where-Object { $_.kind -eq 'account' -and $_.record_uuid -eq $place.Account.uuid }).Count
        try {
            if (-not $linked -and -not $Preview) { [void](Get-Answer POST "/api/documents/$($document.uuid)/links" (ConvertTo-Json -InputObject @{ kind = 'account'; record_uuid = $place.Account.uuid })) }
            $notes += "linked to $(Get-AccountFolderName $place.Account)"
        } catch {
            if ((Get-Kind $_) -ne 'Refused') { throw }
            $notes += "not linked to $(Get-AccountFolderName $place.Account): $($_.Exception.Message)"
        }
    } elseif ($place.Folder -and $place.Folder.parent_uuid -and $place.Folder.parent_uuid -eq (Get-Library).AccountsFolder) {
        $notes += 'not linked: no account has that name'
    }
    $answer.Note = $notes -join '; '
    $answer
}

# What is in $Root but for the script's own. Without -Force: a hidden file (desktop.ini) isn't yours.
function Get-RootItems { @(Get-ChildItem -LiteralPath $Root | Where-Object { $_.Name -notin $OwnNames }) }

function Get-RelativePath([string]$Path) { $Path.Substring($Root.Length).TrimStart('\', '/') }

# The files in a folder of $Root's, but for unfinished downloads and what Settings.txt ignores.
function Get-FolderFiles($Folder) {
    Get-ChildItem -LiteralPath $Folder.FullName -Recurse -File -ErrorAction SilentlyContinue -ErrorVariable unread |
        Where-Object { $_.Extension -notin $Unfinished } |
        ForEach-Object { if (Test-Ignored (Get-RelativePath $_.DirectoryName)) { $script:IgnoredCount++ } else { $_ } }
    foreach ($one in $unread) { $script:Unread += @{ Path = Get-RelativePath "$($one.TargetObject)"; Why = $one.Exception.Message } }
}

# Is there anything new, by the records alone? Asked before Nuggets is, so the schedule makes no
# call while nothing here has changed. What waits for something else is asked about again: a file left
# before, once an hour or when Settings.txt changed; a folder that wasn't one of Nuggets', once a day.
function Test-Something {
    $records = Read-Records
    foreach ($item in (Get-RootItems)) {
        if ($item.PSIsContainer) {
            $record = $records["$($item.Name)\"]
            if ($record -and (ConvertTo-Instant $record.at).AddDays(1) -gt [DateTimeOffset]::UtcNow) { continue }
            $files = @(Get-FolderFiles $item)
        } else { $files = @($item | Where-Object { $_.Extension -in $Extensions }) }
        foreach ($file in $files) {
            $record = $records[(Get-RelativePath $file.FullName)]
            if (-not (Test-Unchanged $record $file)) { return $true }
            if ($record.result -ne 'Left') { continue }
            $last = ConvertTo-Instant $record.at
            if ($last.AddMinutes(50) -lt [DateTimeOffset]::UtcNow -or $last.UtcDateTime -lt [IO.File]::GetLastWriteTimeUtc($ChoicesFile)) { return $true }
        }
    }
    $false
}

# The files to send: the documents straight in $Root (another kind of file there is left alone),
# and every file in a folder that is one of Nuggets'. No file of another folder is sent.
function Get-Files($Library) {
    $files = @()
    $script:LeftAlone = @()
    $script:Unread = @()
    $script:IgnoredCount = 0
    foreach ($item in (Get-RootItems)) {
        if (-not $item.PSIsContainer) {
            if ($item.Extension -in $Extensions) { $files += $item } elseif ($item.Extension -notin $Unfinished) { $script:LeftAlone += $item.Name }
            continue
        }
        $name = $item.Name.Trim()
        $its = @(Find-Folder $Library $null $name)
        if (-not $its.Count) { $its = @(Find-Renamed $Library $null "/$name") }
        if ($its.Count) { $files += @(Get-FolderFiles $item) }
        elseif (-not (Test-Ignored $item.Name)) { $script:LeftAlone += "$($item.Name)\" }
    }
    @($files | Sort-Object FullName)
}

function Write-Some([string[]]$Lines) {
    $Lines | Select-Object -First 10 | ForEach-Object { Write-Host "    $_" }
    if ($Lines.Count -gt 10) { Write-Host "    and $($Lines.Count - 10) more" }
}

# May this folder's documents be sent? Yes from the first run in a folder that holds nothing but the
# script; one that holds more (the script's folder was moved to Documents, say) is asked about,
# once, before anything there is sent.
function Confirm-Root {
    $roots = Read-Map $RootsFile
    if ($roots.ContainsKey($Root)) { return $true }
    if (@(Get-RootItems).Count) {
        if ($Unattended) { Stop-As Settings "It hasn't uploaded from $Root to this Nuggets before, and there are other things in it." }
        $files = @(Get-Files (Get-Library))
        Write-Host "  It hasn't uploaded from this folder to this Nuggets before, and there are other things in it:" -ForegroundColor Yellow
        Write-Host "    $Root"
        Write-Host '  Every time it runs, it copies to Nuggets the documents straight in this folder and those in the'
        Write-Host "  folders named as Nuggets' are. Your files stay where they are, and it adds Nuggets' folders here."
        Write-Host "  Now that is $($files.Count) file(s), less those Nuggets has already:"
        Write-Some @($files | ForEach-Object { Get-RelativePath $_.FullName })
        Write-Host '  To see first what it would do with each, press Enter, then double-click "Preview".'
        # As text first: no answer at all (the window's input closed) is an empty list, which matches nothing and so isn't a no.
        $answer = [string](Read-Host '  Use this folder? Type Y for yes, or just press Enter for no')
        if (-not ($answer -match '^\s*y(es)?\s*$')) {
            Write-Host '  Nothing was uploaded.'
            return $false
        }
    }
    $roots[$Root] = (Get-Date).ToString('yyyy-MM-dd')
    Save-Json $RootsFile $roots
    $true
}

# -Resend: forget, of the files deleted in Nuggets, those a person picks, so that they are sent as new
# ones. Answers their paths. A copy that wasn't picked stays deleted until the picked one is there.
function Reset-Deleted($Files, $Sent, $Records) {
    $deleted = @($Files | ForEach-Object { Get-RelativePath $_.FullName } | Where-Object {
        Test-Gone $Records[$_]
    })
    if (-not $deleted.Count) { Write-Host '  No file here was deleted in Nuggets.'; return }
    Write-Host "  $($deleted.Count) file(s) here were deleted in Nuggets:"
    $deleted | ForEach-Object { Write-Host "    $_" }
    $answer = ([string](Read-Host '  Upload which again? Type ALL, or part of a name, or just press Enter for none')).Trim()
    if (-not $answer) { return }
    foreach ($path in $deleted) {
        if ($answer -ne 'all' -and $path.IndexOf($answer, [StringComparison]::OrdinalIgnoreCase) -lt 0) { continue }
        $record = $Records[$path]
        foreach ($hash in @($Sent.Keys | Where-Object { $_ -eq $record.sha256 -or $Sent[$_] -eq $record.document })) { $Sent.Remove($hash) }
        foreach ($hash in @($script:FoundAs.Keys | Where-Object { $_ -eq $record.sha256 -or $script:FoundAs[$_] -eq $record.document })) { $script:FoundAs.Remove($hash) }
        $Records.Remove($path)
        Write-Host "  To upload again: $path"
        $path
    }
    Save-Json $SentFile $Sent
    Save-Records $Records
}

$Colours = @{ Uploaded = 'Green'; 'Already there' = 'Cyan'; Different = 'Yellow'; Deleted = 'Yellow'; Left = 'Yellow'; Refused = 'Red' }
$PreviewWords = @{ Uploaded = 'Would upload'; 'Already there' = 'Would skip'; Different = 'Would skip'; Deleted = 'Would skip'; Left = 'Would wait'; Refused = 'Would refuse' }

# Send every file there is to send. Answers the exit code.
function Send-Files {
    $files = @(Get-Files (Get-Library))
    $sent = Read-Map $SentFile
    $records = Read-Records
    if ($Preview) { Write-Host '  A preview: nothing is sent, and nothing is changed here or in Nuggets.' -ForegroundColor Cyan }
    if ($script:LeftAlone.Count) {
        Write-Host "  Left alone, as they aren't documents or Nuggets has no folder of that name:" -ForegroundColor DarkGray
        Write-Some $script:LeftAlone
    }
    if ($script:IgnoredCount) { Write-Host "  Not uploaded: $($script:IgnoredCount) file(s) in folders that Settings.txt ignores." -ForegroundColor DarkGray }
    # Kept for Test-Something. One that is Nuggets' folder now is no longer left alone.
    foreach ($path in @($records.Keys | Where-Object { $_.EndsWith('\') })) { $records.Remove($path) }
    foreach ($name in $script:LeftAlone) { if ($name.EndsWith('\')) { Set-Record $records $name $null '' '' 'Left alone' '' } }
    if ($Resend) {
        $picked = @(Reset-Deleted $files $sent $records)
        # First, so that it is the one uploaded, not a copy of it.
        $files = @($files | Sort-Object { (Get-RelativePath $_.FullName) -notin $picked }, FullName)
    }
    $count = @{ Uploaded = 0; 'Already there' = 0; Different = 0; Deleted = 0; Left = 0; Refused = 0 }
    $unchanged = 0
    $asBefore = @()
    $done = 0
    foreach ($folder in $script:Unread) {
        Write-Result 'Left' $folder.Path "the folder couldn't be opened, so nothing in it was uploaded: $($folder.Why)" 'Yellow'
        $count.Left++
    }
    try {
        foreach ($file in $files) {
            $path = Get-RelativePath $file.FullName
            # As it is now: a run may have waited minutes on the rate limit.
            $file.Refresh()
            if (-not $file.Exists) { continue }
            $record = $records[$path]
            $same = Test-Unchanged $record $file
            $documents = Get-Documents
            # One deleted there that is back (a restored backup, or a copy of it sent again) is looked at anew.
            $known = $same -and $record.result -in $Settled -and ($record.result -ne 'Deleted' -or ((Test-Gone $record) -and -not $documents.ByUuid.ContainsKey([string]$sent[$record.sha256])))
            if ($known) {
                $result = @{ What = $record.result; Note = $record.note; Hash = $record.sha256; Document = $record.document }
                if (Test-Gone $record) { $result.What = 'Deleted'; $result.Note = Get-DeletedNote $record }
                elseif ($Preview -and $record.result -eq 'Uploaded') { $result.What = 'Already there' }
            } else { $result = Invoke-File $file $path $sent $records $record }
            Set-Record $records $path $file $result.Hash $result.Document $result.What $result.Note
            $old = $same -and $record.result -eq $result.What -and $record.note -eq $result.Note
            if ($Preview) {
                $note = $result.Note
                if ($result.What -eq 'Already there') { $note = (@('already in Nuggets', $note) | Where-Object { $_ }) -join '; ' }
                Write-Result $PreviewWords[$result.What] $path $note $Colours[$result.What]
                $count[$result.What]++
            } elseif ($old -and $result.What -in 'Uploaded', 'Already there') { $unchanged++ }
            elseif ($old) { $asBefore += "$path  ($($result.Note))" }
            else {
                Write-Result $result.What $path $result.Note $Colours[$result.What]
                $count[$result.What]++
            }
            # Not after each: with thousands of files the whole table would be written thousands of times.
            if (-not $known -and ++$done % 50 -eq 0) { Save-Records $records }
        }
    } finally {
        Save-Records $records
        if ($script:Library) { Save-Places $script:Library }
    }
    Write-Host ''
    $not = $count.Different + $count.Deleted + $count.Left + $count.Refused
    if ($Preview) {
        Write-Host ('  It would upload {0}, skip {1} already in Nuggets, and not upload {2} for the reasons above.' -f $count.Uploaded, $count['Already there'], $not)
        return 0
    }
    if ($asBefore.Count) {
        Write-Host '  Still not uploaded, as in the last run:' -ForegroundColor DarkGray
        Write-Some $asBefore
    }
    if (-not $files.Count -and -not $not) {
        Write-Host '  There is nothing to upload. Put files in the folder they belong in, then run this again:'
        Write-Host "  $Root"
        return 0
    }
    Write-Host ('  {0} uploaded, {1} already in Nuggets, {2} not uploaded, {3} unchanged since the last run.' -f $count.Uploaded, $count['Already there'], ($not + $asBefore.Count), $unchanged)
    Write-Host '  Your files are all still where they were.'
    if ($not) { 1 } else { 0 }
}

# Send-File, with what may go wrong with one file turned into its result; what no file can be blamed for stops the run.
function Invoke-File($File, [string]$Path, $Sent, $Records, $Record) {
    try { return Send-File $File ([string][IO.Path]::GetDirectoryName($Path)) $Sent $Records $Record }
    catch {
        $problem = $_.Exception
        $kind = Get-Kind $_
        if ($kind -eq 'Unreachable') {
            # This file alone, such as one a proxy hangs up on? Then the others needn't wait for it.
            try { [void](Invoke-Api GET '/api/documents/folders') } catch { throw $problem }
            $kind = 'Later'
        }
        # The document it was is kept, so one deleted meanwhile is still known.
        $document = ''
        if ($Record) { $document = $Record.document }
        if ($kind -eq 'Refused') { return @{ What = 'Refused'; Note = $problem.Message; Hash = ''; Document = $document } }
        if ($kind -eq 'Later') { return @{ What = 'Left'; Note = "$($problem.Message); it will be tried again"; Hash = ''; Document = $document } }
        throw $problem
    }
}

# --- The schedule ------------------------------------------------------------------

function Set-Schedule([string]$OnOff) {
    $there = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    if ($OnOff -eq 'Off') {
        if ($there) { Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false }
        Write-Host '  The schedule is off. Double-click "Upload to Nuggets" to upload.'
        return
    }
    # conhost --headless: no window, not even for a moment.
    $arguments = '--headless powershell.exe -NoProfile -ExecutionPolicy Bypass -File "{0}" -Unattended' -f (Join-Path $Here (Split-Path -Leaf $PSCommandPath))
    $action = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\conhost.exe" -Argument $arguments
    $trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 15)
    $rules = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Hours 2)
    [void](Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $rules -Description 'Uploads the documents in the Nuggets Uploads folder to Nuggets.' -Force)
    Write-Host '  The schedule is on: every 15 minutes while you are signed in to Windows.'
}

# --- Run -----------------------------------------------------------------------------

# What the schedule leaves for a person to find, since it has no window.
function Save-Attention([string]$Text) {
    [IO.File]::WriteAllText($AttentionFile, "$Text`r`n`r`nPut it right, then double-click ""Upload to Nuggets"" in the Script folder.`r`n", $Utf8)
}

function Invoke-Run {
    if ($Schedule -eq 'Off') { Set-Schedule Off; return 0 }
    $settings = Read-Settings
    $why = ''
    $ask = $NewToken -or -not $settings
    while ($true) {
        try {
            $script:Choices = Read-Choices
            # The schedule asks nothing of Nuggets until there is something to send.
            if ($Unattended -and -not (Test-Something)) { return 0 }
            if ($ask) {
                if ($Unattended) { Stop-As SignIn 'It has no address and token yet.' }
                $given = Read-SignIn $settings $why
                if (-not $given) { Write-Host '  Nothing was uploaded: it needs an address and a token.'; return 2 }
                $settings = $given
                $ask = $false
                Save-Settings $settings
                Write-Host '  The address and the token work, and are saved for next time.'
            }
            Connect-Nuggets $settings
            if ($Schedule -eq 'On') { Test-Access } else { Write-Host "  Nuggets: $($settings.Address)" }
            Select-Records $settings
            Confirm-Choices (Get-Library)
            if ($Preview) { return Send-Files }
            if (-not (Confirm-Root)) { return 0 }
            if ($Schedule -eq 'On') { Set-Schedule On; return 0 }
            Sync-Folders
            $code = Send-Files
            if ([IO.File]::Exists($AttentionFile)) { [IO.File]::Delete($AttentionFile) }
            $days = Get-TokenDaysLeft $settings.Token
            if ($null -ne $days -and $days -le 14) { Write-Host "  The token ends in $days day(s). Create another in Nuggets, then run ""New token""." -ForegroundColor Yellow }
            return $code
        } catch {
            $kind = Get-Kind $_
            $problem = $_.Exception.Message
            if ($kind -eq 'SignIn' -and -not $Unattended) {
                Write-Host "  $problem" -ForegroundColor Yellow
                $why = $problem
                $ask = $true
                continue
            }
            if (-not $kind) { throw }
            Write-Host "  $problem" -ForegroundColor Red
            Write-Host '  Nothing on this computer was changed. The next run goes on from here.'
            Write-Log "Stopped: $problem"
            # Only a person can put these right.
            if ($kind -eq 'SignIn') { $problem += "`r`n`r`nA new token is made in Nuggets: Settings > MCP Access." }
            if ($Unattended -and $kind -in 'SignIn', 'Settings') { Save-Attention $problem }
            if ($kind -ne 'SignIn') { return 3 }
            return 2
        }
    }
}

# One at a time: the schedule's and a double-click's would send the same files.
$mutex = New-Object Threading.Mutex($false, 'NuggetsUpload')
try { $mine = $mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $mine = $true }
if (-not $mine) {
    Write-Host '  It is running already. Try again in a minute.'
    exit 4
}
$exitCode = 3
try {
    if (@($Unattended, $Preview, $Resend, $NewToken, [bool]$Schedule | Where-Object { $_ }).Count -gt 1) { throw 'Use one of -Unattended, -Preview, -Resend, -NewToken and -Schedule at a time.' }
    Write-Host ''
    $exitCode = Invoke-Run
} catch {
    Write-Host "  Something went wrong: $($_.Exception.Message)" -ForegroundColor Red
    Write-Log "Stopped: $($_.Exception.Message) $($_.InvocationInfo.PositionMessage)"
} finally {
    if ($script:Api) { $script:Api.Dispose() }
    $mutex.ReleaseMutex()
}
exit $exitCode
