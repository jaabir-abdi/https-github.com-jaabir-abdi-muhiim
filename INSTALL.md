# Install Muhiim on your computer (Windows)

The system runs from one folder with Node.js. It needs no internet and no extra packages.
The database is one file: `data/muhiim.db`. The server creates it on the first start.

## What you need

- Windows 10 or 11
- Node.js 22 or newer: https://nodejs.org (choose the LTS version)
- The project folder: `C:\Users\admin\Documents\freebuff`
- Or the download `muhiim-site.zip`: right-click it, click **Extract All**, and open the folder that has `package.json`

## Step 1: Check Node.js

Open **Command Prompt** or **PowerShell** and run:

```
node --version
```

It must show `v22.x.x` or higher. If not, install Node.js 22 from the link above.

## Step 2: Start the system

**Easy way on Windows:** open the project folder and double-click `start.bat`.
It starts the server and opens http://127.0.0.1:8099 in your browser.
On the first start it runs `npm install` (needs internet once).
Keep the black window open while you use the system. Close it to stop the server.

**`start.ps1`** does the same job in PowerShell. It finds the site folder by itself,
even when you start it from another folder. Right-click `start.ps1` and click
**Run with PowerShell**, or run:

```
powershell -ExecutionPolicy Bypass -File start.ps1
```

**By hand:** in the project folder, open a terminal (right-click in the folder, then
**Open in Terminal**) and run:

```
npm start
```

On the first start the server creates `data\muhiim.db` and prints four staff passwords
one time only:

```
  First run: staff accounts created. Save these passwords now.
   muhim.manager       ...
   muhim.reception     ...
   muhim.operations    ...
   muhiim.deputy       ...
```

Copy all four passwords now. They are not shown again.

## Step 3: Open the pages

Keep the terminal window open while you use the system. Then open:

- Public site: http://127.0.0.1:8099/
- Staff desk: http://127.0.0.1:8099/staff.html

Sign in with `muhim.manager` and the password from Step 2.

The accounts are:

| Username | Role | Can do |
|---|---|---|
| `muhim.manager` | Manager | All work except finance changes; sees finance read-only |
| `muhim.reception` | Receptionist | Clients, worker registration, daily invoices, payments, expenses |
| `muhim.operations` | Operations | Workers, jobs, projects, stock; no money |
| `muhiim.deputy` | Deputy Manager | Full finance: invoices, quotations, payments, expenses, reports and documents; sees workers, clients, jobs, projects and stock read-only |

The Deputy Manager cannot open Team (staff accounts), settings, backups, export or
Messages. These stay with the manager. The manager can make a new account for any
role, including Deputy Manager, from **Team > New account**.

To stop the server, press `Ctrl+C` in the terminal, or close the black window.

## The database

- File: `data\muhiim.db` (created at first start, not in the project download).
- `database.sql` in this folder is the full database structure and default data
  (all tables, indexes, settings, worker categories). You do not need to import it:
  the server creates the same structure by itself.
- Staff accounts are not in `database.sql`. The server creates them on the first start
  with random passwords, so no fixed password is ever stored.
- A database from an older copy is updated by itself on the next start, so it accepts
  the Deputy Manager role. It does not get the `muhiim.deputy` account. Make it in
  **Team > New account** with the role **Deputy Manager**, or copy `data\muhiim.db`
  from the computer that has it.

Useful commands:

```
npm run backup             Make a copy in data\backups\muhiim-<date>.db
npm run passwd muhim.manager   Set a new password (needs a username argument)
```

## Use the data on another computer

1. Stop the server on the old computer.
2. Copy the whole project folder to the new computer.
3. Copy `data\muhiim.db` from the old computer to `data\muhiim.db` in the new folder.
   If `data\muhiim.db-wal` and `data\muhiim.db-shm` exist, copy them too.
4. On the new computer, open the folder and run `npm start`.
5. Sign in with your existing staff passwords.

## Reset to an empty database

1. Stop the server.
2. Delete the `data` folder.
3. Run `npm start` again. The server makes a new database and prints new passwords.

Keep a backup first if you need the old records. See `BACKUP-RESTORE.md`.

## If the port is in use

The default port is 8099. To use another port in PowerShell:

```
$env:PORT=8100; npm start
```

Then open http://127.0.0.1:8100/staff.html.
