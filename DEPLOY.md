# Put Muhiim online (Node host with a persistent disk)

The public site and the staff desk run from one Node.js server.
The server needs a disk, because it keeps the database in a file.
A static host (Netlify, GitHub Pages) cannot run the login or the database.

## What the host must give you

- Node.js 22 or newer
- one web service that runs `npm start`
- a persistent disk, mounted at a folder you choose (example: `/var/data`)
- a public URL, and HTTPS (most hosts add HTTPS for you)

## Environment variables

| Name | Value | Why |
|---|---|---|
| `HOST` | `0.0.0.0` | The host's proxy must reach the server. The default `127.0.0.1` is for your own computer only. |
| `PORT` | leave it | The host sets it. The server reads it. |
| `DATA_DIR` | the disk folder, e.g. `/var/data` | The database file `muhiim.db` and the backups go here. The default is `./data`, which is deleted on each deploy. |
| `COOKIE_SECURE` | leave it, or `1` | `auto` adds the Secure flag when the request comes over HTTPS. Set `1` if your proxy does not send `x-forwarded-proto`. |
| `NODE_VERSION` | `22` | Only if the host does not read `engines` in `package.json`. |

## Step 1: Put the code in a Git repository

The project folder is not a Git repository yet.

```bash
cd /c/Users/admin/Documents/freebuff
git init
git add .
git commit -m "Muhiim site and staff system"
```

Then make an empty repository on GitHub and push to it:

```bash
git remote add origin https://github.com/YOUR-NAME/muhiim.git
git branch -M main
git push -u origin main
```

`data/` and `.env` are in `.gitignore`, so the database and secrets stay out.

## Step 2: Create the web service on Render

1. Sign in at https://dashboard.render.com and click **New > Web Service**.
2. Connect your GitHub repository.
3. Set these fields:
   - **Runtime**: Node
   - **Build Command**: `npm install`
   - **Start Command**: `npm start`
   - **Instance type**: a paid plan. Free plans cannot use a disk.
4. Under **Advanced**, add the environment variables from the table above.
   Add `HOST` = `0.0.0.0` and `DATA_DIR` = `/var/data`.
5. Still under **Advanced**, click **Add Disk**:
   - **Name**: `muhiim-data`
   - **Mount Path**: `/var/data`
   - **Size**: 1 GB is enough for years of text records.
6. Set **Health Check Path** to `/`.
7. Click **Create Web Service**.

Railway, Fly.io and a plain VPS also work. On Railway: add a volume, mount it at
`/data`, and set `DATA_DIR=/data`. Railway sets `PORT` for you. Set `HOST=0.0.0.0`.

## Step 3: Read the first-run passwords

On the first start the server creates three staff accounts and prints their
passwords **one time** in the deploy log:

```
  First run: staff accounts created. Save these passwords now.
   muhim.manager       ...
   muhim.reception     ...
   muhim.operations    ...
```

Open **Logs** in the Render dashboard and copy all three. Give each person only
their own line. The accounts are:

- `muhim.manager` — full control
- `muhim.reception` — clients, workers, job requests, invoices, payments
- `muhim.operations` — workers, jobs, projects, stock; no money

If you lose a password, open a Shell on the service and run:

```bash
npm run passwd muhim.manager
```

## Step 4: Test the live site

1. Open `https://YOUR-SERVICE.onrender.com/` — the public site.
2. Open `https://YOUR-SERVICE.onrender.com/staff.html` — the sign-in card.
3. Sign in as `muhim.manager`. The overview should show real numbers from the database.
4. Add one worker and one client, then reload the page. The rows must still be there.
   If they are gone, the disk is not mounted, or `DATA_DIR` is wrong.
5. In the browser, open the developer tools, go to **Application > Cookies**, and check
   that the `sid` cookie has the **Secure** flag. It should, because the site is HTTPS.

## Step 5: Backups

The database is one file on the disk. Run a backup from a Shell on the service:

```bash
npm run backup
```

This writes `$DATA_DIR/backups/muhiim-<date>.db`. Copy that file off the host now and
then, for example to your own computer. A disk can fail.

## Step 6: Your own domain (optional)

In Render, open the service, click **Settings > Custom Domains**, add
`muhiim.example`, and add the DNS record that Render shows at your domain seller.
HTTPS is automatic. No code change is needed.

## Things to keep in mind

- **Keep one instance.** The database is a single file. Two instances would write to
  it at the same time. Do not turn on scaling.
- **Free plans lose data.** Without a disk, every deploy or restart deletes the database.
- **The deploy log shows the passwords once.** Copy them at the first deploy.
- **Uploads:** the project has no upload feature, so the disk only holds the database
  and the backups.
