# Setting up "Sign in with Microsoft"

Email Cleaner's **Sign in with Microsoft** button uses Microsoft's own sign-in library (MSAL). For it to work, Microsoft needs to know about your site. You register it once in the Azure portal, which is free, and copy one ID into the app.

It takes about 10 minutes. You only do this once.

---

## Step 1: Open App registrations

1. Go to <https://portal.azure.com> and sign in with any Microsoft account.
2. In the search bar at the top, type **App registrations** and open it.

> **If Azure says you need a directory or tenant:** Microsoft no longer lets a personal account register apps on its own. Create a free Azure account at <https://azure.microsoft.com/free>. Registering an app is free, though the sign-up may ask for a card to verify your identity. Then come back to **App registrations**.

## Step 2: Register the app

Click **+ New registration** and fill in:

| Field | Value |
|---|---|
| **Name** | `Email Cleaner` (users see this on Microsoft's sign-in screen) |
| **Supported account types** | **Accounts in any organizational directory and personal Microsoft accounts** (the multitenant + personal option). This lets Outlook.com, Hotmail and Live users *and* work/school users sign in. |
| **Redirect URI: platform** | **Single-page application (SPA)**. It must be SPA, not "Web". |
| **Redirect URI: address** | `https://YOUR-SITE/auth-redirect.html`, for example `https://spam-cleaner.netlify.app/auth-redirect.html` |

Click **Register**.

## Step 3: Copy the Application (client) ID

You're now on the app's **Overview** page. Copy the **Application (client) ID**. It looks like `1a2b3c4d-1234-5678-9abc-def012345678`.

This ID is **public**, not a password. It's safe to put in the code. You **don't** need a client secret, so skip "Certificates & secrets".

## Step 4: Add your other site addresses

Go to **Authentication** (or **Manage → Authentication**). Under **Single-page application**, add one redirect URI for every address you'll open the app on:

- `https://spam-cleaner.netlify.app/auth-redirect.html` (your live site, or your custom domain if you have one)
- `https://deploy-preview-1--spam-cleaner.netlify.app/auth-redirect.html` (a Netlify preview, only if you want to test sign-in there)
- `http://localhost:3000/auth-redirect.html` (for running the app on your own computer)
- your Render address + `/auth-redirect.html`, if you also deploy there

Each address must match **exactly**, including `https://` and the `/auth-redirect.html` ending. Azure doesn't allow wildcards, so every preview link needs its own entry. Click **Save**.

## Step 5: Add the mail permission

1. Open **API permissions** and click **+ Add a permission**.
2. Choose **Microsoft Graph**, then **Delegated permissions**.
3. Search for **Mail.ReadWrite**, tick it, and click **Add permissions**.

`User.Read` is already there; keep it. You don't need to click "Grant admin consent". Each user approves the permissions for themselves when they first sign in.

## Step 6: Put the client ID into the app

Pick **one** of these:

- **Option A (easiest):** send the client ID to Claude and it will commit it for you.
- **Option B:** on GitHub, open `microsoft-auth-config.json` in the repository, click the pencil icon, paste the ID between the quotes, and commit:
  ```json
  {
    "clientId": "1a2b3c4d-1234-5678-9abc-def012345678"
  }
  ```
- **Option C:** in Netlify, go to **Site configuration → Environment variables** and add `VITE_MICROSOFT_CLIENT_ID` = your client ID. Then redeploy. This overrides the file.

After the site rebuilds, the Outlook tab shows **Sign in with Microsoft**. If no ID is set, it shows a notice and falls back to pasting an access token.

## Step 7: Test it

1. Open your site, choose the **Outlook** tab, and click **Connect**.
2. Click **Sign in with Microsoft**, pick your account, and approve the permissions.
3. The app should show your address and start scanning.

---

## Things to know

- **The "unverified" label.** Until you complete Microsoft's *publisher verification* (under **Branding & properties**, which needs a Microsoft partner account), the consent screen labels the app "unverified". **Personal accounts can still sign in.** Many **work/school** organizations block unverified apps, so those users may need their IT admin to approve Email Cleaner.
- **Sessions.** Sign-in lasts for the browser tab. The app quietly renews Microsoft's access token in the background, so scans don't fail after an hour. Closing the tab, or clicking **Disconnect**, forgets the session.
- **Pop-up blockers.** If the sign-in window is blocked, use **"Sign in with a full-page redirect instead"** under the button.

## Troubleshooting

The app explains most problems in its own words. The usual causes:

| Message in the app | Fix |
|---|---|
| "registered as a "Web" platform" / `AADSTS70002 … must include a 'client_secret'` | The address was added under **Web** instead of **Single-page application**. Under **Authentication**, delete it from the **Web** section, then **Add a platform → Single-page application** and add it there (Step 4). No client secret is needed. |
| "This site's address isn't registered in your Azure app" | Add the exact address it shows (ending in `/auth-redirect.html`) under **Authentication → Single-page application** (Step 4). |
| "Microsoft doesn't recognise this app for your type of account" | **Supported account types** must be *any organizational directory and personal Microsoft accounts*. Change it under **Authentication** (or the **Manifest**: `signInAudience` = `AzureADandPersonalMicrosoftAccount`). |
| "needs an administrator to approve this app" | The user's organization blocks user consent. An IT admin must approve the app, or the user can sign in with a personal account. |
| "Your browser blocked the Microsoft sign-in window" | Allow pop-ups for the site, or use the full-page redirect link. |
| The button doesn't appear | The client ID isn't set yet, or the site hasn't been rebuilt since you set it (Step 6). |
