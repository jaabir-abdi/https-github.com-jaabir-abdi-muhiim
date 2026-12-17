# Muhiim Facility Services — Railway deployment without GitHub

This package combines the previously approved website update, original server files, database schema and existing documentation. All six original backend files are present. Only server/server.js has been changed: public static routes are restricted to the three HTML pages and the assets directory; malformed URL encoding receives HTTP 400 instead of risking a crash. No business rules, records, schema or staff credentials have been altered. The private database is deliberately NOT included in this source ZIP. Keep the existing muhiim-2026-12-17T05-14-48Z.db backup separately, outside the extracted directory. Never upload it to GitHub or as application source code.

## A. Local check on Windows

Extract this ZIP into a new folder. Do not overwrite your original project until you have checked the result. Install Node.js 22 LTS or newer if necessary. For a private local test with existing records, make a COPY of your backup named muhiim.db inside the new folder's data directory. In PowerShell opened in the extracted folder, run `npm start`. Open http://127.0.0.1:8099/ and http://127.0.0.1:8099/staff.html. Existing credentials apply to a restored database. Stop with Ctrl+C. The .railwayignore and .gitignore files exclude data and database files from normal source uploads; keep the original backup outside the project anyway.

## B. Set up Railway

1. Open https://railway.com/ and sign in. Select a suitable plan with persistent volume support. Costs depend on usage. Create an empty project named Muhiim Facility Services and add an Empty Service (name it muhiim).
2. Attach a volume to that service, mounted at /data. Use one replica only. Set the service variables HOST=0.0.0.0, DATA_DIR=/data, COOKIE_SECURE=1. Leave PORT to Railway. Use Node.js 22 or newer (package.json specifies >=22.5.0). Disable sleep/serverless if you need scheduled backups while idle. Do not create a public domain yet.
3. From PowerShell in the extracted project folder run:

```powershell
npm install -g @railway/cli
railway login
railway link
```

Select your project, environment and empty service when prompted. If needed, run `railway service` to select the service.

## C. Transfer your existing data privately before the application starts

The backup is a standalone SQLite file. Use the volume-file transfer command with the backup's actual local path, for example:

```powershell
railway volume files upload "C:\Users\admin\Downloads\muhiim-2026-12-17T05-14-48Z.db" /muhiim.db
railway volume files list /
```

The destination /muhiim.db is relative to the volume root; it will be /data/muhiim.db inside the service. Confirm the exact file name. If the volume cannot be accessed before the first deployment, do not start the Muhiim server against it: temporarily set the Railway service Start Command to `node -e "setInterval(()=>{},60000)"`, leave healthcheck and public networking unconfigured, run `railway up`, and upload the backup to the mounted volume. This temporary process does not open the database. Verify the upload, then set Start Command to `npm start` and redeploy. Never upload a backup over a running SQLite database or replace a live volume without a fresh backup and a planned offline restoration. For a new empty database instead, skip the private transfer.

## D. Deploy and secure the system

Set the service Start Command to `npm start` (the package already defines it). Run `railway up` from this directory. Confirm logs show the server starting. If you restored the original backup, use your existing staff credentials; the server does not print new passwords for existing staff. If creating a new database, the initial passwords are printed in deployment logs; they are temporary and should be replaced immediately. For both cases, before exposing the website, use a Railway SSH shell (`railway ssh`) and run the password reset command separately for each of the three users (use strong unique passwords and do not type passwords into command arguments):

```
npm run passwd -- muhim.manager
npm run passwd -- muhim.reception
npm run passwd -- muhim.operations
```

These commands revoke existing sessions for that account. They ask for a password in the shell; avoid screen sharing or recording during entry. Check the actual business phone, email, client portfolio claims and contact links; original placeholder contact information was not changed. After confirming startup and data restoration, generate a domain via service Settings > Networking > Public Networking (or `railway domain`). Use HTTPS and check the login cookie is Secure. Test each role, public enquiry, invoice printing and a manual backup. Check data survives a redeployment. Configure your own domain only if you own it. Maintain off-host backup copies and restrict access to staff and backups. A complete production security audit and live browser/host testing remain outstanding.

Official docs: https://docs.railway.com/cli/up and https://docs.railway.com/volumes and https://docs.railway.com/cli/volume

## Verified locally (Node 22.16.0)

- Backend JavaScript syntax; actual HTTP server boot using a temporary restored copy of the supplied SQLite backup.
- Three HTML pages and three JPEGs returned HTTP 200. Private backend, database and project paths returned 404, including encoded traversal variants. Invalid URL encoding returned 400.
- Unauthenticated API access rejected; all three staff logins, session cookie flags, overview, worker/category lists, representative role restrictions and logout passed using test credentials set only on the disposable database copy.
- Receptionist created a test worker with $10 automatic invoice/payment; document API returned successfully; public enquiry and manager manual backup succeeded on that copy.
- SQLite integrity and foreign key checks passed before and after tests. Original database not altered. No public deployment, browser rendering test or exhaustive security audit was performed.
