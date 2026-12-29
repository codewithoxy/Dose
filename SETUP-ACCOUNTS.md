# Turn on accounts: email codes for everyone

People type their email, get a code, and they're in. New and returning people use the same step. Two email templates matter: **Confirm signup** goes to new people, **Magic Link** goes to people who already have an account. Both must contain `{{ .Token }}`.

People can also press **Start without an account**. Those tasks stay in their browser and you won't see those people in Supabase until they add an email.

Do these steps **in this order**. Turning on sign-ups before email works would leave new users stuck waiting for a code that never arrives.

Time needed: about 30 minutes.

---

## Step 1. Upload the new files to GitHub

Upload `index.html`, `app.js`, `styles.css`, `README.md`, `SETUP-ACCOUNTS.md` and the `supabase` folder.
If you haven't uploaded the Help page update yet, upload its `help` folder too.
Don't upload or change `config.js`.

Commit message: `Add sign-up, sign-in codes, forgot password and optional phone`

## Step 2. Run the database setup

Supabase → **SQL Editor** → **New query** → paste all of `supabase/signup.sql` → **Run**.

You should see "Success. No rows returned".

**Why:** this creates usernames and optional phone numbers (`profiles`), optional invite codes (`invite_codes`), and the database rules that check every sign-up (unique username; an invite code, if one is typed, must be valid).

> **Already ran an older signup.sql?** Run `supabase/open-signup.sql` once instead. It makes the invite code optional and changes nothing else.

Already ran an earlier copy of `signup.sql`? Run this one anyway. It's safe to run again and adds the phone column.

**Your own username:** your account got one made from your email. To pick your own, run this (change both values):

```sql
update public.profiles set username = 'ayush'
where id = (select id from auth.users where email = 'you@gmail.com');
```

## Step 3. Get a Gmail App Password (for sending emails)

Supabase's built-in email only sends to you (your project's team), so your friends would never get their codes. You'll send through your Gmail instead.

1. Open your Google Account → **Security**.
2. Turn on **2-Step Verification** if it's off. App passwords need it.
3. Search for **App passwords** in the account search bar and open it.
4. Name it `Dose Supabase` → **Create**.
5. Copy the 16-character password. You'll see it only once.

**Treat it like a password:** it can send email as you. Never put it in `config.js` or GitHub. It goes only into Supabase.

## Step 4. Connect Gmail to Supabase

Supabase → **Authentication** → **Emails** → **SMTP Settings** → turn on **Enable custom SMTP**.

| Field | Value |
|---|---|
| Sender email | your Gmail address |
| Sender name | `Dose` |
| Host | `smtp.gmail.com` |
| Port number | `465` |
| Username | your Gmail address |
| Password | the 16-character App Password (no spaces) |

Click **Save changes**. Supabase checks the connection when you save.

Note: your friends will see your Gmail address as the sender.

## Step 5. Put the code in the emails

Supabase → **Authentication** → **Emails** → **Templates**.

**Confirm signup** template. Subject: `Your Dose code`. Message body:

```html
<h2>Confirm your email</h2>
<p>Enter this code in Dose to finish creating your account:</p>
<p style="font-size:28px;font-weight:bold;letter-spacing:6px">{{ .Token }}</p>
<p>The code expires in 1 hour. If you didn't sign up for Dose, ignore this email.</p>
```

**Reset password** template. Subject: `Your Dose password reset code`. Message body:

```html
<h2>Reset your password</h2>
<p>Enter this code in Dose, then choose a new password:</p>
<p style="font-size:28px;font-weight:bold;letter-spacing:6px">{{ .Token }}</p>
<p>The code expires in 1 hour. If you didn't ask for this, ignore this email. Your password stays the same.</p>
```

**Magic Link** template (used when someone with an account signs in). Subject: `Your Dose sign-in code`. Message body:

```html
<h2>Sign in to Dose</h2>
<p>Enter this code in Dose to sign in:</p>
<p style="font-size:28px;font-weight:bold;letter-spacing:6px">{{ .Token }}</p>
<p>The code expires in 1 hour. If you didn't try to sign in, ignore this email. Nobody can sign in without this code.</p>
```

Save each of the three.

**Why only the code and no link:** some email apps open links by themselves to scan them, which can use up the code before your friend types it.

## Step 6. Turn on sign-ups

Supabase → **Authentication** → **Sign In / Providers**:

1. **Allow new users to sign up** → **On**.
2. Open **Email** in the provider list:
   - **Confirm email** → **On** (must stay on).
   - **Minimum password length** → `8`.
3. Save.

Supabase → **Authentication** → **URL Configuration**:

- **Site URL** → `https://codewithoxy.github.io/Dose/`
- **Redirect URLs** → add `https://codewithoxy.github.io/Dose/`

## Step 7. Invite codes (optional)

Anyone with the link can now create an account without a code. The sign-in screen no longer asks for one, so skip this step unless you go back to invite-only. To make one:

SQL Editor → New query:

```sql
insert into public.invite_codes (max_uses, note, code)
values (2, 'friends', upper(encode(extensions.gen_random_bytes(5), 'hex')))
returning code;
```

It shows a code like `1E8ED29A18`, which works for 2 sign-ups. Send it to your friends privately.

Other useful commands:

```sql
-- see all codes and how often they were used
select code, uses, max_uses, active, note, created_at from public.invite_codes order by created_at desc;

-- switch a code off
update public.invite_codes set active = false where code = '1E8ED29A18';

-- see who has signed up
select p.username, u.email, u.created_at, u.email_confirmed_at is not null as confirmed
from public.profiles p join auth.users u on u.id = p.id order by u.created_at;
```

## Step 8. Test it yourself before your friends do

1. Hard-refresh the site with **Ctrl + Shift + R**.
2. Sign out, then press **Use a password instead** → **Forgot password?** with your own email.
3. Check that the email arrives (look in spam too), enter the code and a new password.
4. ✅ If you land in the app, email works, and your friends can sign up.
5. Sign out, type your email and press **Send my code**. That checks the Magic Link template.
6. Do the same with an email that has never used Dose. That checks the Confirm signup template.

---

## Good to know

- **Phone numbers are optional contact info.** People can add one in Settings → Account. They're saved in international format (`+919876543210`). Nobody checks that a number is real, and Dose never sends SMS. See them with:
  ```sql
  select p.username, p.phone, u.email from public.profiles p join auth.users u on u.id = p.id order by p.username;
  ```

- **The dashboard's "Add user" button works.** An account made there gets a username from its email (for example `rahul.k@gmail.com` becomes `rahul_k`).
- **Sign-up is open.** Anyone who has the link can make an account. Their tasks are private (Row Level Security), but every sign-up sends an email through your Gmail. If strangers start signing up, switch it off in Authentication → Sign In / Providers → **Allow new users to sign up**.
- **Codes expire after 1 hour.** People can ask for a new one after 60 seconds. Only the newest code works.
- **Invite codes are no longer on the sign-in screen.** The table stays in the database in case you want invite-only again.
- **Free Supabase rate limit:** with custom SMTP, Supabase sends up to 30 auth emails per hour by default. That's plenty for a few friends. Change it under Authentication → Rate Limits if needed.

## If something goes wrong

| What you see | What to check |
|---|---|
| "We couldn't send the email" | Step 4: check the App Password and that port is 465. |
| Email arrives without a code | Step 5: the template must contain `{{ .Token }}`. Sign-in codes use the **Magic Link** template. |
| "New accounts are switched off right now" | Step 6: turn on Allow new users to sign up. |
| Account created but no email ever | Step 4 isn't saved, or it's in spam. Check Authentication → Logs. |
