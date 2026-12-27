# Uploads the documents in the folder that holds this script's own ("Nuggets Uploads", with
# Script, Receipts, Accounts and so on in it) to the Nuggets documents library.
# README.txt says how to use it. It needs nothing but the PowerShell Windows comes with (5.1),
# and calls only the API an access token reaches (Settings > MCP Access, level 2).
#
#   Upload to Nuggets.cmd          runs it in a window that stays open
#   -NewToken                      asks for the address and the token again
#   -Schedule On | Off             a Windows task that runs it every 15 minutes, or none
#   -Unattended                    what that task runs: no window, no questions
#
# Exit codes: 0 done, 1 some files failed or were left, 2 it needs an address and a token,
# 3 Nuggets couldn't be reached or refused, 4 it is running already.
#
# Keep this file ASCII: Windows PowerShell reads a script with no BOM in the machine's code page.
[CmdletBinding()]
param(
    [switch]$Unattended,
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

$Uploaded = Join-Path $Root 'Uploaded'
$Already = Join-Path $Root 'Already in Nuggets'
$Failed = Join-Path $Root 'Failed'
$LogFile = Join-Path $Here 'Upload log.txt'
$AttentionFile = Join-Path $Root 'UPLOADS STOPPED - read me.txt'
# What in $Root is the script's own: never uploaded, whatever Nuggets' folders are called.
$OwnNames = (Split-Path -Leaf $Here), 'Uploaded', 'Already in Nuggets', 'Failed', (Split-Path -Leaf $AttentionFile)
$SettingsFile = Join-Path $SettingsFolder 'settings.json'
$SentFile = Join-Path $SettingsFolder 'sent.json'
$RootsFile = Join-Path $SettingsFolder 'locations.json'
$PlacesFile = Join-Path $SettingsFolder 'folders.json'
$Utf8 = New-Object System.Text.UTF8Encoding($false)

# --- Problems -----------------------------------------------------------------

# Stop what is being done, as one of: SignIn (the address or the token), Unreachable, Refused
# (this file or folder won't be taken), Later (this file waits for the next run).
function Stop-As([string]$Kind, [string]$Message) {
    $problem = New-Object System.Exception($Message)
    $problem.Data['Kind'] = $Kind
    throw $problem
}

function Get-Kind($ErrorRecord) { [string]$ErrorRecord.Exception.Data['Kind'] }

# --- Text, files --------------------------------------------------------------

function Write-Log([string]$Text) {
    $line = '{0:yyyy-MM-dd HH:mm:ss}  {1}{2}' -f (Get-Date), $Text, [Environment]::NewLine
    # The log open in another program doesn't stop the uploads.
    try { [IO.File]::AppendAllText($LogFile, $line, $Utf8) } catch { Write-Verbose $_.Exception.Message }
}

function Write-Result([string]$What, [string]$Path, [string]$Note, [ConsoleColor]$Colour) {
    Write-Host ('  {0,-14}' -f $What) -ForegroundColor $Colour -NoNewline
    Write-Host $Path -NoNewline
    if ($Note) { Write-Host "  ($Note)" -ForegroundColor DarkGray } else { Write-Host '' }
    $line = '{0,-14} {1}' -f $What, $Path
    if ($Note) { $line += "  ($Note)" }
    Write-Log $line
}

# Written whole or not at all: beside the file first, then over it.
function Save-Json([string]$Path, $Value) {
    [void][IO.Directory]::CreateDirectory((Split-Path -Parent $Path))
    $temporary = "$Path.new"
    [IO.File]::WriteAllText($temporary, (ConvertTo-Json -InputObject $Value -Depth 5), $Utf8)
    # [NullString]: PowerShell gives $null to .NET as an empty text, which Replace refuses.
    if ([IO.File]::Exists($Path)) { [IO.File]::Replace($temporary, $Path, [NullString]::Value) } else { [IO.File]::Move($temporary, $Path) }
}

# A saved table of texts; empty when there is none. One that can't be opened stops the run, since
# starting over would forget what was sent; only one that is spoiled starts over, kept as .bad.
function Read-Map([string]$Path) {
    $map = @{}
    if (-not [IO.File]::Exists($Path)) { return $map }
    try { $text = [IO.File]::ReadAllText($Path) } catch { Stop-As Unreachable "$Path couldn't be opened: $($_.Exception.GetBaseException().Message)" }
    try { (ConvertFrom-Json $text).PSObject.Properties | ForEach-Object { $map[$_.Name] = [string]$_.Value } }
    catch {
        Write-Host "  $Path couldn't be read, so it starts over." -ForegroundColor Yellow
        [IO.File]::Copy($Path, "$Path.bad", $true)
    }
    $map
}

# A name in Nuggets as Windows can have it: "Home/Auto" is the folder "Home_Auto" here.
function ConvertTo-WindowsName([string]$Name) {
    $safe = ($Name -replace '[<>:"/\\|?*\x00-\x1f]', '_').Trim().TrimEnd('.', ' ')
    if ($safe -match '^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$') { $safe = "_$safe" }
    if ($safe) { $safe } else { '_' }
}

# Move a file out of the way, into the same subfolder of $To, never over a file already there.
function Move-Out($File, [string]$To, [string]$Subfolder) {
    $folder = $To
    if ($Subfolder) { $folder = Join-Path $To $Subfolder }
    [void][IO.Directory]::CreateDirectory($folder)
    $path = Join-Path $folder $File.Name
    for ($n = 2; [IO.File]::Exists($path); $n++) {
        $path = Join-Path $folder ('{0} ({1}){2}' -f $File.BaseName, $n, $File.Extension)
    }
    [IO.File]::Move($File.FullName, $path)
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

# The days left before the token ends, from the token itself; null when it doesn't say.
function Get-TokenDaysLeft([Security.SecureString]$Token) {
    try {
        $payload = (Get-PlainText $Token).Split('.')[1].Replace('-', '+').Replace('_', '/')
        $payload = $payload.PadRight($payload.Length + (4 - $payload.Length % 4) % 4, '=')
        $claims = ConvertFrom-Json ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($payload)))
        [Math]::Floor(([DateTimeOffset]::FromUnixTimeSeconds([long]$claims.exp) - [DateTimeOffset]::UtcNow).TotalDays)
    } catch {
        $null
    }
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
$script:LeftAlone = @()

function Connect-Nuggets($Settings) {
    if ($script:Api) { $script:Api.Dispose() }
    # Redirects aren't followed, so the token goes to the address given and nowhere else.
    $handler = New-Object Net.Http.HttpClientHandler -Property @{ AllowAutoRedirect = $false; UseCookies = $false }
    $script:Api = New-Object Net.Http.HttpClient($handler) -Property @{ BaseAddress = [Uri]$Settings.Address; Timeout = [TimeSpan]::FromMinutes(5) }
    $script:Api.DefaultRequestHeaders.Authorization = New-Object Net.Http.Headers.AuthenticationHeaderValue('Bearer', (Get-PlainText $Settings.Token))
    # Read again from the Nuggets this is now.
    $script:Library = $null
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
            # Nuggets always gives a code; a firewall in front of it, which may dislike one file, doesn't (below).
            if (Get-Field $body 'code') { Stop-As SignIn "Nuggets refused the token: $reason" }
        }
        # Before the check for an answer that isn't Nuggets': a proxy in front of it may refuse the size itself.
        if ($status -eq 413) { Stop-As Refused 'Nuggets, or a proxy in front of it, says it is too large' }
        if ($status -eq 429 -or $status -in 502, 503, 504) { Stop-As Unreachable "Nuggets can't answer now: $reason" }
        if ($status -ge 500 -or $status -in 408, 425) { Stop-As Later $reason }
        if ($null -eq $body -and $Method -eq 'POST') {
            if ($status -lt 300) { Stop-As Later "Nuggets' answer was cut short" }
            Stop-As Refused "something in front of Nuggets refused it (status $status)"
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
    $answer = Invoke-Api $Method $Path $Json
    if ($answer.Status -in 404, 409) { $script:Library = $null; Stop-As Later $answer.Reason }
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

# Every document a query finds, page by page.
function Get-Documents([string]$Query) {
    for ($page = 1; ; $page++) {
        $answer = Get-Answer GET "/api/documents?limit=200&page=$page&$Query"
        $answer.documents
        if ($page * 200 -ge $answer.total) { return }
    }
}

# --- The library's folders and accounts -------------------------------------------

# Read once a run: the folders, the accounts, and which folder in Accounts is which account's.
function Get-Library {
    if ($script:Library) { return $script:Library }
    $folders = New-Object Collections.ArrayList
    foreach ($folder in (Get-Answer GET '/api/documents/folders').folders) { [void]$folders.Add($folder) }
    $library = @{ Folders = $folders; Accounts = @((Get-Answer GET '/api/accounts?include_hidden=true&exclude_closed=false').accounts); AccountOf = @{}; Ambiguous = @{}; Documents = @{} }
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
# 401K"). Documents alone aren't enough: "Summaries" may hold one account's so far.
function Find-AccountFolders($Library) {
    foreach ($folder in $Library.Folders) {
        if (-not $Library.Places.ContainsKey($folder.uuid)) { continue }
        $its = @($Library.Accounts | Where-Object { $_.uuid -eq $Library.Places[$folder.uuid] })
        if ($its.Count) { $Library.AccountOf[$folder.uuid] = $its[0] }
    }
    $own = @($Library.Folders | Where-Object { $_.parent_uuid -eq $Library.AccountsFolder })
    foreach ($folder in $own) {
        $named = @(Find-Account $Library (ConvertTo-WindowsName $folder.name))
        $was = $Library.AccountOf[$folder.uuid]
        # Another account has the name now: whose folder it is, is for a person to say.
        if ($was -and $named.Count -eq 1 -and $named[0].uuid -ne $was.uuid) { $Library.Ambiguous[$folder.uuid] = $true }
        if ($was -and $named.Count -le 1) { continue }
        if ($named.Count -eq 1) { $Library.AccountOf[$folder.uuid] = $named[0] }
        elseif ($named.Count) { $Library.Ambiguous[$folder.uuid] = $true }
    }
    $unnamed = @($own | Where-Object { -not $Library.AccountOf.ContainsKey($_.uuid) -and -not $Library.Ambiguous.ContainsKey($_.uuid) })
    if (-not $unnamed.Count) { return }
    $owners = @{}
    foreach ($document in (Get-Documents 'kind=account')) {
        $at = Get-Folder $Library $document.folder_uuid
        while ($at -and $at.parent_uuid -ne $Library.AccountsFolder) { $at = Get-Folder $Library $at.parent_uuid }
        if (-not $at) { continue }
        if (-not $owners.ContainsKey($at.uuid)) { $owners[$at.uuid] = @{} }
        foreach ($link in $document.links) { if ($link.kind -eq 'account') { $owners[$at.uuid][$link.record_uuid] = $true } }
    }
    foreach ($folder in $unnamed) {
        if (-not $owners.ContainsKey($folder.uuid) -or $owners[$folder.uuid].Count -ne 1) { continue }
        $account = @($Library.Accounts | Where-Object { $owners[$folder.uuid].ContainsKey($_.uuid) })
        if (-not $account.Count) { continue }
        $names = $folder.name.ToLowerInvariant(), $account[0].name.ToLowerInvariant()
        if (-not ($names[0].Contains($names[1]) -or $names[1].Contains($names[0]))) { continue }
        if ($account[0].uuid -notin @($Library.AccountOf.Values | ForEach-Object { $_.uuid })) { $Library.AccountOf[$folder.uuid] = $account[0] }
    }
}

function Get-Folder($Library, $Uuid) {
    if ($Uuid) { $Library.Folders | Where-Object { $_.uuid -eq $Uuid } | Select-Object -First 1 }
}

function Add-Folder($Library, [string]$Name, $ParentUuid) {
    $folder = Get-Answer POST '/api/documents/folders' (ConvertTo-Json -InputObject @{ name = $Name; parent_uuid = $ParentUuid })
    [void]$Library.Folders.Add($folder)
    $folder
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
# a file there stays where it is (Later) until the folder's name is put right.
function Resolve-Place([string]$Path) {
    $library = Get-Library
    $at = $null
    $account = $null
    $walked = ''
    foreach ($part in ($Path -split '[\\/]' | Where-Object { $_ })) {
        $name = $part.Trim()
        $walked = "$walked/$name"
        $parent = Get-Field $at 'uuid'
        $inAccounts = $parent -and $parent -eq $library.AccountsFolder
        $next = @($library.Folders | Where-Object { $_.parent_uuid -eq $parent -and (ConvertTo-WindowsName $_.name) -eq $name })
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
        # One renamed in Nuggets, still in the same folder there.
        if (-not $next.Count) { $next = @(Get-Folder $library $library.Places[$walked] | Where-Object { $_ -and $_.parent_uuid -eq $parent }) }
        if (-not $next.Count -and $inAccounts) { Stop-As Later "Nuggets has no account named '$name'" }
        if (-not $next.Count) {
            if (-not $at) { Stop-As Later "Nuggets has no folder '$name'" }
            if ( $at.default_key -in 'bills', 'rsus') { Stop-As Later "Nuggets has no folder '$name' in $($at.name)" }
            $next = @(Add-Folder $library $name $parent)
        }
        $at = $next[0]
        if ($library.Ambiguous.ContainsKey($at.uuid)) { Stop-As Later "the folder '$name' could be for more than one account; rename it in Nuggets, or use another account folder" }
        if ($library.AccountOf.ContainsKey($at.uuid)) { $account = $library.AccountOf[$at.uuid] }
    }
    @{ Folder = $at; Account = $account }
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

# Make the library's folders here, and one for each open account.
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
            if (-not (Add-Here $here)) { continue }
            $library.Places[$here] = $folder.uuid
            Add-Below $folder.uuid $here
            if ($folder.uuid -ne $library.AccountsFolder) { continue }
            $have = @($library.AccountOf.Values | ForEach-Object { $_.uuid })
            foreach ($account in $library.Accounts) {
                if ($account.hide_account -or $account.close_account -or $account.uuid -in $have) { continue }
                [void](Add-Here "$here/$(Get-AccountLocalName $library $account)")
            }
        }
    }
    Add-Below $null ''
    foreach ($uuid in $library.AccountOf.Keys) { $library.Places[$uuid] = $library.AccountOf[$uuid].uuid }
    Save-Json $PlacesFile $library.Places
}

# --- Files -----------------------------------------------------------------------

# The whole file, or Later while another program is writing it.
function Read-File($File) {
    try { , [IO.File]::ReadAllBytes($File.FullName) } catch { Stop-As Later "it couldn't be read: $($_.Exception.GetBaseException().Message)" }
}

# The documents of a folder; $null is the library's top.
function Get-FolderDocuments($Folder) {
    $key = Get-Field $Folder 'uuid'
    if (-not $key) { $key = 'none' }
    $library = Get-Library
    if (-not $library.Documents.ContainsKey($key)) { $library.Documents[$key] = @(Get-Documents "folder=$key") }
    $library.Documents[$key]
}

# What was sent is kept by the SHA-256 of its bytes, since Nuggets itself takes the same file twice:
# its document's uuid, or, from just before it is sent until the answer, "sending" and the time.

# The document these bytes were sent as, or null. A send whose answer never came (the connection or
# the computer stopped) is looked for by its name among what the folder got since; ten minutes
# allow for two clocks. One sent as other bytes isn't it.
function Find-Sent([string]$Known, $File, $Place, $Sent) {
    if ($Known -like 'sending *') {
        $since = [DateTimeOffset]::Parse($Known.Substring(8), [Globalization.CultureInfo]::InvariantCulture).AddMinutes(-10)
        return Get-FolderDocuments $Place.Folder | Where-Object { $_.original_filename -eq $File.Name -and (ConvertTo-Instant $_.created_at) -ge $since -and $_.uuid -notin $Sent.Values -and ($File.Extension -notin $SizeTells -or $_.file_size -eq $File.Length) } | Select-Object -First 1
    }
    $answer = Invoke-Api GET "/api/documents/$Known"
    if ($answer.Status -lt 400) { return $answer.Body }
    if ($answer.Status -ne 404) { Stop-As Later $answer.Reason }
}

# PowerShell 7 reads a time in JSON as a DateTime, 5.1 as text.
function ConvertTo-Instant($Value) {
    if ($Value -is [DateTime]) { [DateTimeOffset]$Value } else { [DateTimeOffset]::Parse([string]$Value, [Globalization.CultureInfo]::InvariantCulture) }
}

# One of the same name and size in the folder it goes in (added on the website), or null. Only for
# the kinds whose size says something: an older Word or Excel file's is rounded up, so an edited
# one often keeps it, and Nuggets stores a picture smaller than it was sent (its metadata goes).
# Never one this script sent: that had other bytes, or its hash would have found it.
$SizeTells = '.pdf', '.docx', '.xlsx'
function Find-Alike($File, $Place, $Sent) {
    if ($File.Extension -notin $SizeTells) { return $null }
    Get-FolderDocuments $Place.Folder | Where-Object { $_.original_filename -eq $File.Name -and $_.file_size -eq $File.Length -and $_.uuid -notin $Sent.Values } | Select-Object -First 1
}

function Save-Sent($Sent, [string]$Hash, $Value) {
    if ($Value) { $Sent[$Hash] = $Value } else { $Sent.Remove($Hash) }
    Save-Json $SentFile $Sent
}

# Upload one file. Answers @{ To; What; Note; Colour }.
function Send-File($File, [string]$Subfolder, $Sent) {
    if ($File.Length -gt $MaxBytes) { Stop-As Refused 'larger than 5 MB' }
    if ($File.Extension -notin $Extensions) { Stop-As Refused 'not a PDF, Word, Excel, JPG or PNG file' }
    $bytes = Read-File $File
    $hash = (Get-FileHash -InputStream (New-Object IO.MemoryStream(, $bytes)) -Algorithm SHA256).Hash
    $place = Resolve-Place $Subfolder
    $document = $null
    if ($Sent.ContainsKey($hash)) { $document = Find-Sent $Sent[$hash] $File $place $Sent }
    # One found by its name and size isn't kept as sent: its bytes may be others.
    $record = [bool]$document
    if (-not $document) { $document = Find-Alike $File $place $Sent }
    $new = -not $document
    if ($new) {
        # The base64 is put in by hand: base64 needs no escaping, and ConvertTo-Json is slow over megabytes.
        $head = (ConvertTo-Json -Compress -InputObject @{ file_name = [string]$File.Name; folder_uuid = (Get-Field $place.Folder 'uuid') }).TrimEnd('}')
        Save-Sent $Sent $hash "sending $([DateTimeOffset]::UtcNow.ToString('o'))"
        try { $body = Get-Answer POST '/api/documents/base64' ($head + ',"content_base64":"' + [Convert]::ToBase64String($bytes) + '"}') }
        catch {
            if ((Get-Kind $_) -eq 'Refused') { Save-Sent $Sent $hash $null }
            throw
        }
        $document = @(Get-Field $body 'documents' | Where-Object { $_ }) | Select-Object -First 1
        if (-not $document) { Stop-As Later "Nuggets' answer wasn't the one expected" }
        $record = $true
    }
    # Kept before anything else can fail: the next run then finishes this file, not sends it again.
    if ($record -and $Sent[$hash] -ne $document.uuid) { Save-Sent $Sent $hash $document.uuid }
    $notes = @()
    if (-not $new) {
        if ($document.name -ne $File.Name) { $notes += "as $($document.name)" }
        $in = Get-Field $document 'folder_uuid'
        if ($in -ne (Get-Field $place.Folder 'uuid')) {
            $folder = Get-Folder (Get-Library) $in
            if ($folder) { $notes += "in the folder $($folder.name)" } else { $notes += 'in no folder' }
        }
    }
    if ($place.Account) {
        $linked = @($document.links | Where-Object { $_.kind -eq 'account' -and $_.record_uuid -eq $place.Account.uuid })
        if (-not $linked.Count) { [void](Get-Answer POST "/api/documents/$($document.uuid)/links" (ConvertTo-Json -InputObject @{ kind = 'account'; record_uuid = $place.Account.uuid })) }
        $notes += "linked to $($place.Account.name)"
    } elseif ($place.Folder -and $place.Folder.parent_uuid -and $place.Folder.parent_uuid -eq (Get-Library).AccountsFolder) {
        $notes += 'not linked: no account has that name'
    }
    $note = $notes -join '; '
    if ($new) { @{ To = $Uploaded; What = 'Uploaded'; Note = $note; Colour = 'Green' } }
    else { @{ To = $Already; What = 'Already there'; Note = $note; Colour = 'Cyan' } }
}

# What is in $Root but for the script's own. Without -Force: a hidden file (desktop.ini) isn't yours.
# Is there anything it may have to send? Asked before Nuggets is, so any folder with a file counts.
function Test-Something {
    foreach ($item in (Get-RootItems)) {
        if (-not $item.PSIsContainer) { if ($item.Extension -in $Extensions) { return $true } }
        elseif (@(Get-ChildItem -LiteralPath $item.FullName -Recurse -File -ErrorAction SilentlyContinue | Where-Object { $_.Extension -notin $Unfinished } | Select-Object -First 1).Count) { return $true }
    }
    $false
}

function Get-RootItems { @(Get-ChildItem -LiteralPath $Root | Where-Object { $_.Name -notin $OwnNames }) }

# The files to send: the documents straight in $Root (another kind of file there is left alone),
# and every file in a folder that is one of Nuggets'. No file of another folder is sent or moved.
function Get-Files($Library) {
    $files = @()
    $script:LeftAlone = @()
    foreach ($item in (Get-RootItems)) {
        if (-not $item.PSIsContainer) {
            if ($item.Extension -in $Extensions) { $files += $item } elseif ($item.Extension -notin $Unfinished) { $script:LeftAlone += $item.Name }
            continue
        }
        $name = $item.Name.Trim()
        $its = @($Library.Folders | Where-Object { -not $_.parent_uuid -and (ConvertTo-WindowsName $_.name) -eq $name })
        if (-not $its.Count) { $its = @(Get-Folder $Library $Library.Places["/$name"] | Where-Object { $_ -and -not $_.parent_uuid }) }
        if ($its.Count) {
            $files += @(Get-ChildItem -LiteralPath $item.FullName -Recurse -File -ErrorAction SilentlyContinue -ErrorVariable unread | Where-Object { $_.Extension -notin $Unfinished })
            foreach ($one in $unread) { Write-Host "  Couldn't look in $($one.TargetObject): $($one.Exception.Message)" -ForegroundColor Yellow }
        } else { $script:LeftAlone += "$($item.Name)\" }
    }
    @($files | Sort-Object FullName)
}

function Write-Some([string[]]$Lines) {
    $Lines | Select-Object -First 10 | ForEach-Object { Write-Host "    $_" }
    if ($Lines.Count -gt 10) { Write-Host "    and $($Lines.Count - 10) more" }
}

# May this folder's documents be sent and moved? Yes from the first run in a folder that holds
# nothing but the script; one that holds more (the script's folder was moved to Documents, say) is
# asked about, once, before anything there is touched.
function Confirm-Root {
    $roots = Read-Map $RootsFile
    if ($roots.ContainsKey($Root)) { return $true }
    if (@(Get-RootItems).Count) {
        if ($Unattended) { Stop-As SignIn "It hasn't uploaded from $Root before, and there are other things in it." }
        $files = @(Get-Files (Get-Library))
        Write-Host "  It hasn't uploaded from this folder before, and there are other things in it:" -ForegroundColor Yellow
        Write-Host "    $Root"
        Write-Host "  Every time it runs, it uploads the documents straight in this folder and every file in the"
        Write-Host "  folders named as Nuggets' are, and moves them to Uploaded or Failed. Now that is $($files.Count) file(s):"
        Write-Some @($files | ForEach-Object { $_.FullName.Substring($Root.Length).TrimStart('\', '/') })
        # As text first: no answer at all (the window's input closed) is an empty list, which matches nothing and so isn't a no.
        $answer = [string](Read-Host '  Use this folder? Type Y for yes, or just press Enter for no')
        if (-not ($answer -match '^\s*y(es)?\s*$')) {
            Write-Host '  Nothing was uploaded or moved. Keep the Script folder in a folder made for uploads.'
            return $false
        }
    }
    $roots[$Root] = (Get-Date).ToString('yyyy-MM-dd')
    Save-Json $RootsFile $roots
    $true
}

# Send every file there is to send. Answers the exit code.
function Send-Files {
    $files = @(Get-Files (Get-Library))
    if ($script:LeftAlone.Count) {
        Write-Host "  Left alone, as they aren't documents or Nuggets has no folder of that name:" -ForegroundColor DarkGray
        Write-Some $script:LeftAlone
    }
    if (-not $files.Count) {
        Write-Host '  There is nothing to upload. Put files in the folder they belong in, then run this again:'
        Write-Host "  $Root"
        return 0
    }
    $sent = Read-Map $SentFile
    $count = @{ Uploaded = 0; 'Already there' = 0; Failed = 0; Left = 0 }
    foreach ($file in $files) {
        $path = $file.FullName.Substring($Root.Length).TrimStart('\', '/')
        $subfolder = [string][IO.Path]::GetDirectoryName($path)
        try {
            # What a download makes before its first byte.
            if ($file.Length -eq 0) { Stop-As Later 'it is empty' }
            $result = Send-File $file $subfolder $sent
        } catch {
            $why = $_.Exception.Message
            $kind = Get-Kind $_
            $problem = $_.Exception
            if ($kind -eq 'Unreachable') {
                # This file alone, such as one a proxy hangs up on? Then the others needn't wait for it.
                try { [void](Invoke-Api GET '/api/documents/folders') } catch { throw $problem }
                $kind = 'Later'
            }
            if ($kind -eq 'Refused') { $result = @{ To = $Failed; What = 'Failed'; Note = $why; Colour = 'Red' } }
            elseif ($kind -eq 'Later') { $result = @{ To = $null; What = 'Left'; Note = "$why; it stays where it is"; Colour = 'Yellow' } }
            else { throw $problem }
        }
        if ($result.To -eq $Uploaded -or $result.To -eq $Already) {
            # Saved again since it was read (a run may wait minutes on the rate limit): the new version is still to send.
            $now = New-Object IO.FileInfo($file.FullName)
            if ($now.Exists -and ($now.Length -ne $file.Length -or $now.LastWriteTimeUtc -ne $file.LastWriteTimeUtc)) {
                $result = @{ To = $null; What = 'Left'; Note = 'it changed while it was sent; the new version goes next time'; Colour = 'Yellow' }
            }
        }
        if ($result.To) {
            try { Move-Out $file $result.To $subfolder }
            catch { $result.Note = "$($result.Note) It couldn't be moved to $(Split-Path -Leaf $result.To): $($_.Exception.Message)".Trim() }
        }
        $count[$result.What]++
        Write-Result $result.What $path $result.Note $result.Colour
    }
    Write-Host ''
    Write-Host ('  {0} uploaded, {1} already in Nuggets, {2} failed, {3} left where they are.' -f $count.Uploaded, $count['Already there'], $count.Failed, $count.Left)
    if ($count.Failed) { Write-Host "  The failed ones are in $Failed" }
    if ($count.Failed + $count.Left) { 1 } else { 0 }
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

function Invoke-Run {
    if ($Schedule -eq 'Off') { Set-Schedule Off; return 0 }
    # The schedule asks nothing of Nuggets until there is something to send.
    if ($Unattended -and -not (Test-Something)) { return 0 }

    $settings = Read-Settings
    $why = ''
    $ask = $NewToken -or -not $settings
    while ($true) {
        try {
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
            if (-not (Confirm-Root)) { return 0 }
            foreach ($folder in $Uploaded, $Failed) { [void][IO.Directory]::CreateDirectory($folder) }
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
            Write-Host '  Files not uploaded yet are still where they were.'
            Write-Log "Stopped: $problem"
            if ($kind -ne 'SignIn') { return 3 }
            [IO.File]::WriteAllText($AttentionFile, "$problem`r`n`r`nDouble-click ""Upload to Nuggets"" in the Script folder to put it right. A new token is made in Nuggets: Settings > MCP Access.`r`n", $Utf8)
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
