Upload to Nuggets
=================

Uploads files from this computer to the Nuggets documents library. It needs Windows 10 or 11
and nothing else.


First time
----------
1. Keep this whole folder somewhere it can stay, such as Documents.
2. In Nuggets, open Settings > MCP Access > Create token. Give it level 2 and copy the token:
   Nuggets shows it once.
3. Double-click "Upload to Nuggets". A window asks for the address you open Nuggets at and the
   token, and checks them. It then makes an Inbox folder here, with the same folders as Nuggets
   and one for each open account.
If Windows says it protected your PC, choose More info, then Run anyway: the file isn't signed.


Each time
---------
1. Put files in the Inbox, in the folder they belong in.
   - Accounts\<account>: filed in that account's folder and linked to the account. Folders
     inside it, such as 2026, work too.
   - Any other folder: filed in the same folder in Nuggets. One Nuggets doesn't have is made,
     except straight in Accounts, Bills or RSUs.
   - Straight in the Inbox: added to Nuggets without a folder.
2. Double-click "Upload to Nuggets".

Each file then leaves the Inbox:
   Uploaded             it is in Nuggets now
   Already in Nuggets   the same file was there, so it wasn't sent again
   Failed               Nuggets won't take it; the window and "Upload log.txt" say why
A file that couldn't be sent this time (Nuggets was down, or the file was still open) stays in
the Inbox for the next run. Nothing is deleted, so empty those folders when you like.

"The same file" is one this script sent before, or a PDF, .docx or .xlsx of the same name and
size in that folder. A picture, .doc or .xls you added on the website is sent once more.

Files a browser is still downloading (.crdownload, .part, .tmp) wait until they are finished.

Nuggets takes PDF, Word, Excel, JPG and PNG files of up to 5 MB.


The token
---------
It is saved encrypted for your Windows account, in %LOCALAPPDATA%\NuggetsUpload. It is never in
this folder or in the log. It can read your ledger and make everyday changes, so treat it as a
password. It asks again when the token ends or is refused; "New token" asks at any time. To stop
it working, revoke it in Nuggets (Settings > MCP Access).


On a schedule (off unless you turn it on)
-----------------------------------------
"Schedule (optional)\Turn on" uploads every 15 minutes while you are signed in to Windows, with
no window. If it needs a new token it leaves "UPLOADS STOPPED - read me.txt" here. Turn it off
before you move or delete this folder, and on again after a move.
