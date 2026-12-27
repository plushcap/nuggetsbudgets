Upload to Nuggets
=================

Copies files from this computer to the Nuggets documents library. It goes one way only: your
files stay where they are and are never moved, changed or deleted, and no document in Nuggets is
replaced or deleted. It needs Windows 10 or 11 and nothing else.


The folder
----------
Nuggets Uploads\           put documents here, in the folder they belong in
   Script\                 this folder: the script, its settings and its log; never uploaded
   Accounts\  Receipts\  Bills\ ...   the same folders as Nuggets, made at the first run


First time
----------
1. Keep the whole Nuggets Uploads folder somewhere it can stay, such as in Documents.
2. In Nuggets, open Settings > MCP Access > Create token. Give it level 2 and copy the token:
   Nuggets shows it once.
3. In the Script folder, double-click "Preview (sends nothing)". A window asks for the address you
   open Nuggets at and the token, and checks them. It then lists each file and whether it would be
   uploaded, skipped or refused, and why. Nothing is sent or changed.
4. If that is right, double-click "Upload to Nuggets".
If Windows says it protected your PC, choose More info, then Run anyway: the file isn't signed.


Each time
---------
1. Put files in the folder they belong in, and leave them there.
   - Accounts\<account>: filed in that account's folder and linked to the account. Folders
     inside it, such as 2026, work too.
   - Any other folder that Nuggets has: filed in the same folder in Nuggets. A new folder inside
     one is made in Nuggets too, such as Taxes\2024\1099s, except straight in Accounts, Bills or
     RSUs.
   - Straight in Nuggets Uploads: added to Nuggets without a folder.
2. Double-click "Upload to Nuggets".

The window and "Upload log.txt" say what came of each new or changed file:
   Uploaded        it is in Nuggets now
   Already there   Nuggets has this file, so it wasn't sent: this script sent it before, or that
                   folder in Nuggets has one of the same name and size
   Different       that folder in Nuggets has a file of this name with other contents. Yours
                   wasn't uploaded. To upload it as well, give it another name.
   Deleted         it was in Nuggets, and was deleted there. It isn't uploaded again, even if you
                   change it. "Send deleted files again" asks which to upload after all.
   Refused         Nuggets won't take it: it isn't a PDF, Word, Excel, JPG or PNG file, its
                   contents aren't what its name says (a web page saved as .xls), or it is larger
                   than 5 MB. It is tried again only once the file changes.
   Left            it couldn't be sent now: Nuggets was down, the file was open, no account has
                   that folder's name, the folder is more than 5 deep, or Settings.txt ignores
                   the folder it goes to in Nuggets.
                   Every run tries it again; the schedule does once an hour.
A file that hasn't changed since the last run is skipped without asking Nuggets about it.
Nuggets stores a picture smaller than it was, so for a picture that the script didn't send, "Already
there" goes by the name alone, and says so. If yours is another picture, give it another name.
Another kind of file of the same name and size is taken for the same file. In the rare case that it
isn't, upload it on Nuggets' Documents page.

Left alone:
   - a folder beside Script whose name isn't one of Nuggets' folders, and all that is in it
   - a file straight in Nuggets Uploads that isn't a PDF, Word, Excel, JPG or PNG file
   - hidden files
   - files a browser is still downloading (.crdownload, .part, .tmp), until they are finished
   - folders named Uploaded, Already in Nuggets and Failed. The first version of this script moved
     files there. To file one again, move it back to its folder: one that is in Nuggets is
     recognized, not sent twice.
The first run in a place that already holds other files or folders shows how many files it would
look at, and does nothing unless you answer Y.


Settings
--------
"Settings.txt" in this folder is made at the first run. Change it in Notepad:
   - Approved account folders: folders in Accounts that match no account in Nuggets. Files in one
     you name there are uploaded to a folder of that name, linked to no account.
   - Ignored folders: not made here, and nothing in them is uploaded. It starts with Taxes\1099s,
     Taxes\W2s and Taxes\Tax Returns. Write them that way, from the top, with the name a folder
     has here or in Nuggets (_ for a / in it). One renamed in Nuggets later is still ignored; one
     moved there isn't.
   - Make account folders: yes also makes a folder here for each open account that has none in
     Nuggets yet.
If a line can't be followed, or an ignored folder is neither here nor in Nuggets, nothing is
uploaded until you put it right.


The token
---------
It is saved encrypted for your Windows account, in %LOCALAPPDATA%\NuggetsUpload. It is never in
this folder or in the log. It can read your ledger and make everyday changes, so treat it as a
password. It asks again when the token ends or is refused; "New token" asks at any time. To stop
it working, revoke it in Nuggets (Settings > MCP Access).
The record of what was sent is in the same place (sent.json and files.csv). Keep it: without it, a
file deleted in Nuggets would be sent again.


On a schedule (off unless you turn it on)
-----------------------------------------
"Schedule (optional)\Turn on" uploads every 15 minutes while you are signed in to Windows, with
no window. While nothing here has changed, it doesn't contact Nuggets. If it needs a new token, or
can't follow Settings.txt, it leaves "UPLOADS STOPPED - read me.txt" in Nuggets Uploads.
Turn it off before you move or delete the folder, and on again after a move.
