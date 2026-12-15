# Backup and Restoration Guide

This guide explains how to check a Muhiim backup and how to restore it.

## Where backups are kept

- Folder: `data/backups/` inside the folder set by `DATA_DIR`. The folder is not served by the website.
- File name: `muhiim-YYYY-MM-DDTHH-MM-SSZ.db` (UTC date and time).
- Automatic backup: one file each business day, at the hour set in **Reports → Edit settings → Daily backup hour** (default 02:00, business time zone).
- Automatic backup runs only once per business day, even if the server restarts.
- Manual backup: **Reports → Run backup now**, or `npm run backup`.
- Retention: files older than `backup_retention_days` (default 14) are removed. The newest 5 files are always kept.
- The database file `muhiim.db` is the live file. The files in `backups/` are copies made with SQLite `VACUUM INTO`.

## 1. Identify a valid backup

1. Open **Reports** in the staff desk as the Manager. The page shows **Last successful backup** and a list of backup files with date, time and size.
2. Or open the folder `data/backups/` and pick the newest file name, for example `muhiim-2026-12-15T07-13-39Z.db`.
3. Check the size is not zero. A normal database is at least tens of kilobytes.
4. Check the backup is recent. A file older than one business day means automatic backup did not run. Check the server log and the audit log for `backup.fail`.

## 2. Restore a backup

Stop the server first. Do not copy over a live database file.

1. Stop the Muhiim server (Ctrl+C in its terminal, or stop the service on the host).
2. Keep the broken database as evidence. Move `data/muhiim.db` to `data/muhiim.broken-YYYY-MM-DD.db`. Also remove `data/muhiim.db-wal` and `data/muhiim.db-shm` if they exist.
3. Copy the chosen backup file to `data/muhiim.db`:
   - Windows: `copy data\backups\muhiim-2026-12-15T07-13-39Z.db data\muhiim.db`
   - Linux / host shell: `cp data/backups/muhiim-2026-12-15T07-13-39Z.db data/muhiim.db`
4. Start the server again (`npm start`, or restart the service).
5. Sign in with the staff account and password that were valid when the backup was made. Password changes made after the backup are lost.

## 3. Verify the restored database

1. **Reports** opens with numbers (income, expenses, outstanding). If the page is empty or shows an error, the file is wrong.
2. Check key record counts in the panels:
   - Clients, Workers, Jobs and Placements: open each list. The total is shown under the search box.
   - Projects and Stock: open each list and confirm the latest records are there.
   - Messages: open the list and one message detail.
   - Invoices and Payments: open the lists and print one invoice from **Print**.
3. Check the audit log in **Team**: the latest entries are from before the backup time.
4. Run a new manual backup after the check. This proves write access works.
5. Check the server console for errors.

## 4. Confirm business records are intact

Compare these against your own records from the backup date:

- Today's payments and expenses in **Reports**.
- One client detail window and its placements.
- One active placement and its fee invoice number.
- One stock item quantity and its movement history (**Stock → History**).
- One website message and its follow-up history.

## Restoration test record

- **2026-12-15:** A backup was made with `Run backup now`, copied to a separate empty data folder on a separate port, and the server was started against that copy. Sign-in, clients, placements, invoices, messages and dashboard counts were present and correct. This test used a copy on the same computer and did not touch the live data folder.
- No restore has been tested on the production host. Run this guide once on a copy after your first deployment.

## Backup failures

- The server writes the action `backup.fail` to the audit log and to the server console error output.
- **Alerts** shows "No recent database backup" when the last successful backup is older than 36 hours.
- Common causes: disk full, no write permission on the data folder, or `DATA_DIR` pointing to a missing drive.
