Upload to Nuggets
=================

Uploads files from this computer to the Nuggets documents library. It needs Windows 10 or 11
and nothing else.


The folder
----------
Nuggets Uploads\           put documents here, in the folder they belong in
   Script\                 this folder: the script and its log; nothing in it is uploaded
   Accounts\  Receipts\  Bills\ ...   the same folders as Nuggets, made at the first run
   Uploaded\  Failed\      where files go once they are done


First time
----------
1. Keep the whole Nuggets Uploads folder somewhere it can stay, such as in Documents.
2. In Nuggets, open Settings > MCP Access > Create token. Give it level 2 and copy the token:
   Nuggets shows it once.
3. In the Script folder, double-click "Upload to Nuggets". A window asks for the address you open
   Nuggets at and the token, and checks them. It then makes the folders.
If Windows says it protected your PC, choose More info, then Run anyway: the file isn't signed.


Each time
---------
1. Put files in the folder they belong in.
   - Accounts\<account>: filed in that account's folder and linked to the account. Folders
     inside it, such as 2026, work too.
   - Any other folder that Nuggets has: filed in the same folder in Nuggets. A new folder inside
     one is made in Nuggets too, except straight in Accounts, Bills or RSUs.
   - Straight in Nuggets Uploads: added to Nuggets without a folder.
2. Double-click "Upload to Nuggets".

Each file then moves to one of these:
   Uploaded             it is in Nuggets now
   Already in Nuggets   the same file was there, so it wasn't sent again
   Failed               Nuggets won't take it; the window and "Upload log.txt" say why
A file that couldn't be sent this time (Nuggets was down, the file was still open, or no account
has that folder's name) stays where it is for the next run. Nothing is deleted, so empty those
folders when you like.

Left alone, never sent or moved:
   - a folder beside Script whose name isn't one of Nuggets' folders, and all that is in it
   - a file straight in Nuggets Uploads that isn't a PDF, Word, Excel, JPG or PNG file
The first run in a place that already holds other files or folders (you moved the folder, or put
only Script in Documents) shows what it would upload, and does nothing unless you answer Y.

"The same file" is one this script sent before, or a PDF, .docx or .xlsx you added on the website
to that folder with the same name and size. A picture, .doc or .xls added there is sent once more.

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
no window. If it needs a new token it leaves "UPLOADS STOPPED - read me.txt" in Nuggets Uploads.
Turn it off before you move or delete the folder, and on again after a move.
