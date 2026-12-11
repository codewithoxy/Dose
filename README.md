# Dose : Task Engine

Your personal day-wise task list. It runs in any browser and syncs between your phone and laptop.
It is built from three free services:

| Part | Service | Job |
|---|---|---|
| Frontend (the screens) | **Netlify** (free hosting) | Serves the HTML, CSS and JS files to your browser |
| Backend (login + database) | **Supabase** (free plan) | Stores your tasks in a Postgres database and checks who you are |
| Live sync | **Supabase Realtime** | Tells your other open devices the moment something changes |

```
Phone / Laptop browser
   │  loads files from ──►  Netlify   (index.html, styles.css, app.js, config.js)
   │
   └─ reads/writes tasks ─►  Supabase
                               ├─ Auth      (email + password)
                               ├─ Postgres  (table: tasks, protected by RLS)
                               └─ Realtime  (pushes changes to your other devices)
```

There is no server code of your own. The browser talks straight to Supabase, and **Row Level Security** in the database decides what each user can see.

---

## What each file does

| File | Why it exists |
|---|---|
| `index.html` | The structure of the page: the sign-in screen, the Today screen, the other pages and the small windows (log a task, Day delivered, search). |
| `styles.css` | All the visuals: colours, layout for phone and laptop, the Today visuals, the organiser and heatmap. |
| `app.js` | All the behaviour: tasks, swipes, XP and levels, the five Today visuals (small SVG drawings that move only when you tick), the saved copy that makes Today open fast, and talking to Supabase. |
| `config.js` | Your Supabase URL and public key. It's kept separate so you never have to edit app code to change projects. |
| `manifest.webmanifest` + `icons/` | Lets you "install" Dose on your phone's home screen like an app. `icon.svg` is the Orbit check logo. The PNGs are made from it: `icon-192/512` for the app, `icon-maskable-512` for Android (extra padding, because Android crops icons into circles or squircles), `apple-touch-icon` for iPhone, and `favicon-32` for older browsers. |
| `supabase/schema.sql` | Creates the database table and its security rules. You run it once. |
| `supabase/signup.sql` | Adds usernames, optional invite codes and the database rules for self sign-up. You run it once (see SETUP-ACCOUNTS.md). |
| `supabase/open-signup.sql` | Upgrade for projects that ran the older signup.sql: makes the invite code optional. Run it once. |
| `help/` | Screenshots and short clips used by the in-app Help page. |
| `media/` | The animated pictures (animated WebP): the sign-in train and its still first frame, the tick burst, the Day delivered celebration and the empty-day cube. They load only when needed. |
| `SETUP-ACCOUNTS.md` | Step-by-step guide to switch on sign-up, email codes and Forgot password. |

---

## Step 1: Try it right now (demo mode, 2 minutes)

While `config.js` still says `YOUR_...`, Dose runs in **demo mode** and saves tasks in that browser only.

You can't just double-click `index.html`. `app.js` is a JavaScript *module*, and browsers block modules opened as `file://` for security reasons. Serve the folder instead:

- **VS Code:** install the "Live Server" extension, right-click `index.html`, then "Open with Live Server", **or**
- **Terminal**, inside this folder: `npx serve .` and open the address it prints.

---

## Step 2: Create a Supabase project (free)

1. Go to https://supabase.com and sign up (GitHub login is easiest).
2. Click **New project**.
   - **Name:** `dose`
   - **Database password:** generate one and save it in your password manager. You won't need it for this app, but you can't see it again later.
   - **Region:** pick the one closest to you (for India: **Mumbai**). A closer region means faster saves.
3. Wait about 2 minutes while the project is created.

**Why Supabase?** It's a real Postgres database, so the SQL you learn here is the same SQL you'd use at work. The free plan has no request limit; the catch is in Step 8.

---

## Step 3: Create the table (run the SQL)

1. In your project, open **SQL Editor**, then **New query**.
2. Open `supabase/schema.sql` from this folder, copy everything, paste it in, and click **Run**.
3. You should see "Success. No rows returned".

What that SQL did, in plain words:

- **Created the `tasks` table.** Each row holds a title, description, priority (1, 2 or 3), day, done flag and timestamps. `user_id` fills itself with the signed-in user's id (`default auth.uid()`), so the app never has to send it.
- **Turned on Row Level Security (RLS) with 4 policies:** read, add, edit and delete *only where `user_id` is you*. **This is the lock on your data.**
- **Granted access to signed-in users only.** Newer Supabase projects no longer expose tables automatically, so without this `grant` line the app would get "permission denied".
- **Added the table to Realtime,** so changes are pushed live to your other devices.

---

## Step 4: Create your login and close the door

Dose is for one person, so you don't need a sign-up page. You create your own account by hand and then switch sign-ups off.

1. Go to **Authentication**, then **Users**, then **Add user**, then **Create new user**.
   - Enter your email and a strong password.
   - Tick **Auto Confirm User**. Without it, Supabase would try to send a confirmation email first.
2. Go to **Authentication** and open the sign-in / providers settings. Find **Allow new users to sign up** and **turn it off**.

**Why do this?** Your public key is visible to anyone who opens your site (that's normal). With sign-ups off, nobody else can create an account, and RLS means that even if they could, they'd only ever see their own empty list.

*Dashboard labels change now and then. If a button name doesn't match exactly, look for the closest one.*

---

## Step 5: Connect the app to Supabase

1. In Supabase, open **Project Settings**, then **API Keys** (or the **Connect** button at the top). Copy two things:
   - **Project URL**, which looks like `https://abcdefgh.supabase.co`
   - **Publishable key** (`sb_publishable_...`), or the **anon** key on older projects
2. Paste them into `config.js`:

```js
window.DOSE_CONFIG = {
  supabaseUrl: "https://abcdefgh.supabase.co",
  supabaseKey: "sb_publishable_xxxxxxxx"
};
```

3. Reload the page. You'll see the sign-in screen. Sign in with the account from Step 4.

> ⚠️ **Never** paste the **secret** or **service_role** key into `config.js`. That key skips RLS completely. Anyone who opened your site could read or delete everything.

---

## Step 6: Put it on the internet (Netlify, free)

**Fastest way: drag and drop.**
1. Go to https://app.netlify.com/drop
2. Drag this whole **dose-app** folder onto the page. You get a live link ending in `.netlify.app`.
3. **Sign up or claim the site straight away.** Unclaimed drops are deleted after about an hour.
4. In **Site configuration**, rename it to something like `dose-pandey.netlify.app`.

**To update later:** open your site in Netlify, go to **Deploys**, and drag the updated folder onto the drop area.

**Better way, once you're comfortable:** push this folder to a GitHub repo and connect the repo to Netlify (or Cloudflare Pages / Vercel). Every `git push` then deploys automatically. This is the habit you want for real projects.

---

## Step 7: Install it on your phone

Open your Netlify link on the phone and sign in once (Dose remembers you), then:
- **Android (Chrome):** menu ⋮, then **Add to Home screen** or **Install app**.
- **iPhone (Safari):** Share button, then **Add to Home Screen**.

It now opens full-screen from its own icon, like a normal app.

---

## Step 8: Know the free-plan limits

- **The project pauses after 7 days with no activity.** If you use Dose daily, this never happens. If it does, Supabase emails you first; open the dashboard and click **Restore**.
- **There are no automatic backups on the free plan.** Once a month, export your data: **Table Editor**, then `tasks`, then **Export to CSV**.
- **You get 2 active free projects per account,** so plan your other side projects around that.

---

## Step 9: Let friends create their own accounts

Sign-up with a username, email codes and "Forgot password" are built in, but they stay off until you set them up.
Follow **SETUP-ACCOUNTS.md** step by step (about 30 minutes). It covers the database setup (`supabase/signup.sql`), sending email through Gmail, the email templates, and (optional) invite codes.

## How to use Dose

The layout works like a database dashboard: a top bar with the day you are looking at, a slim sidebar (on a phone, a bottom tab bar), and pages.

| Where | What it does |
|---|---|
| **Top bar** | ‹ › or tap the date to change day. **+ Log task** opens the task panel. **Search** (Ctrl K or /) finds any task or command. The avatar menu has the theme (Dark, System, Light) and Sign out. |
| **Today** | The home screen: how many tasks are left, a small visual of the day (capsule Mon, hourglass Tue, gauge Wed, blocks Thu, rings Fri, capsule at the weekend; change it in Settings → Appearance), a bar that shrinks as you finish, category chips, Next up, the list and a quick-add box. Finishing the last task opens **Day delivered**. |
| **Tasks** | A table of the day's tasks. Quick-add row at the top (end with `!1`, `!2` or `!3` for priority), filters for text, status, category and priority. Tap a row to edit it in the side panel. On a phone, swipe right to finish and left to delete. |
| **Week** | A pill organiser (one box per day that fills as you finish) and seven columns, one per day. Tap a box or a day's header to open it, or a task to edit it. |
| **Routines** | Every repeating task, its next date and a Stop button. |
| **Insights** | A 15-week heatmap, 30-day completion, streaks, category and priority breakdowns, level and today's mission. |
| **Settings** | Default priority and category, week start, vibration, theme, density, Today visual, JSON export, copy summary. Saved per device. |
| **Help** | The built-in manual with screenshots and short clips. Opens from the sidebar (the ? icon), the More menu on a phone, or the ? key. |

**Keys (laptop):** N log a task, Ctrl K or / search, ← → change day, T today, ? help.

**XP:** High +30, Medium +20, Low +10, and +50 when a whole day is done. Every 250 XP is a new level.

---

## Common mistakes (and their fixes)

| Symptom | Cause | Fix |
|---|---|---|
| Blank page when you double-click `index.html` | Modules don't load from `file://` | Use Live Server or `npx serve .` |
| "Email or password is wrong" | User not created, or not confirmed | Step 4: add the user with **Auto Confirm** ticked |
| Tasks don't save, console says `permission denied` / `42501` | The `grant` or the RLS policies are missing | Run `schema.sql` again (it's safe to re-run) |
| Saves work but the other device doesn't update live | Table not in Realtime | Re-run `schema.sql`; the other device also refreshes when you switch back to it |
| Everything stopped working after a holiday | The free project was paused | Supabase dashboard, then **Restore project** |

---

## Your next learning steps (one at a time)

1. **Today:** get it live (Steps 2–7) and use it for real.
2. **Next:** open `schema.sql` and explain each RLS policy in your own words. Then try to break it: sign in as a second test user (switch sign-ups on for a minute) and confirm you can't see the first user's tasks.
3. **After that:** move the code into a GitHub repo and set up auto-deploy. That's your first real CI/CD pipeline.
