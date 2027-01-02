# Connect Gmail and Google Calendar

You connect a wolf to your Google account with a Google project that you make yourself. You need a Google account and a web browser.

## Before you start

**This setup has been tested against a fake Google. It has not yet been tried end to end with a real Google account.** Some steps may not work as written, above all the ones on Google's pages.

The wolf should be online. A wolf in a sandbox cannot use services.

The wolf needs an up-to-date Wolfpack. With an older one, step 4 keeps waiting, and if you disconnect, the connection stays at **Disconnect pending** until the wolf is updated.

You need a Wolfpack hub, because your Google project's ID and secret are kept there. Without one, the setup stops and says so before you create anything at Google.

Read [the risk](#the-risk) before you connect real mail. A wolf can have one Google connection.

## What the wolf can and can't do

You choose once for Gmail and once for Calendar. Either can be **Off**, but not both.

| Choice | The wolf can | The wolf can't |
|---|---|---|
| Gmail: **Read only** | Search and read your mail and list drafts. | Write anything. |
| Gmail: **Read and draft** | The same, and create and change drafts for you to check. | Send, reply, forward or delete with its Google tools. |
| Calendar: **Read** | List and open events. | Change anything. |
| Calendar: **Add and move events** | The same, and add, move and change events. | Invite people or delete events without your OK (see below). |

**A wolf cannot change a draft that has formatting or attachments.** That includes drafts you write in Gmail's normal editor. It can create a new draft instead.

The wolf's Google tools can never send mail. There is no send, reply or forward tool, and you cannot turn one on. This is about the tools. See [the risk](#the-risk) for what the wolf's shell could do with the sign-in.

Some calendar actions always need your OK first:

- Inviting people.
- Deleting an event.
- Changing or moving an event that has guests. This also applies to repeating events, events someone else organised, and anything the wolf cannot check.

### What is on at the start

The tools that fit the access you chose start as **Allow**, with two exceptions. **Invite people to events** starts as **Ask first** (with **Add and move events**). **Delete events** starts as **Off**. Both can only be **Off** or **Ask first**. You can set any other tool to **Ask first** too.

### How asking works

The wolf does not make the call. It files a request, and you find it in the thread that asked, on the **Approvals** page and in **Needs you**. The card shows Wolfpack's summary: for an invitation, every guest and the event's times; for a change, the old and new times. Text that came from Google is marked. Choose **Allow once** or **Don't allow**. See [Ask first](connections.md#ask-first).

Without your OK, the wolf's tools never invite anyone, never delete an event, never change an event that has guests or one of the other kinds above, and never make Google email anyone. The only call that makes Google email people is an invitation you allowed. A change you allow to an event with guests sends them no email.

If the event changes while the request waits, nothing is sent. If the answer from Google is lost, the card says it may or may not have gone out; check your calendar. It is not sent again. This is about the tools, not the wolf's shell: see [the risk](#the-risk).

## Make your Google project

You do this once. Your other wolves can reuse it.

Pick **Personal mode**. It works only for the Google account that owns the project, so sign in to Google with the account whose mail and calendar you want to connect. Google says Personal mode needs no app review and shows no "unverified app" warning. You cannot change a project to or from Personal mode later. See [Google's page on user types](https://support.google.com/cloud/answer/15549945).

Do not use an **External** app in **Testing**. Google ends its sign-in after 7 days.

With a work or school account, your administrator may block some of these steps.

1. In the console, open your wolf's page, choose **Connections**, **Add service**, then **Gmail and Google Calendar**.
2. Step 1 of 4, **What may … do?**: choose for **Gmail** and **Calendar**, then **Continue**. If your project is already saved, you go straight to [Sign in](#sign-in).
3. Step 2 of 4, **Make your Google project**: choose **Open Google ↗**. It opens [Google's Personal mode setup page](https://console.cloud.google.com/auth/overview/personal?apis=ws,wsmcp,tasksmcp&clientType=desktop&isAgent=true). The link also turns on some Google services the wolf does not use. That gives the wolf no extra access: the permissions you allow at sign-in decide what it can reach.
4. On Google's page:
   1. Choose **Create a new project**. Fill in the names it asks for. Any name will do.
   2. Set the application type to **Desktop app**.
   3. Tick **Use this client for an AI-powered agent**.
   4. Read the data policy, tick **I agree**, and choose **Continue**.
5. Google shows a **Client ID** and a **Client Secret**. Keep this page open. Google may not show the secret again.

Google can give several projects the same name (`my-project`), so tell them apart by the **project ID**. The Client ID and Client Secret must come from the same client, in the same project.

Google's pages change. If yours looks different, follow [Google's quick setup for personal use](https://developers.google.com/workspace/guides/configure-mcp-servers) and pick a Desktop app.

## Turn on the APIs

Turn on only the ones for what you chose. Step 2 in the console has a button for each. Open each link, check that your new project is selected at the top, and choose **Enable**. If it already says the API is enabled, you are done.

- [Gmail API](https://console.cloud.google.com/apis/library/gmail.googleapis.com)
- [Google Calendar API](https://console.cloud.google.com/apis/library/calendar-json.googleapis.com)

See [Google's help on enabling APIs](https://developers.google.com/workspace/guides/enable-apis).

## Give the console the ID and secret

1. Back in the console, choose **I have them**.
2. Step 3 of 4, **Copy two things from Google**: paste the **Client ID** and the **Client Secret** (or use the **Paste** buttons, if your browser shows them), then **Continue**.

**Back** and your browser's Back button go to the step before. If you reload the page before the connection is made, setup starts again at step 1. **Cancel** leaves setup.

When you connect another wolf, the console skips the project steps. To use another project, choose **Use a different project** on step 1. Saving it replaces the saved project for wolves that sign in later.

## Sign in

Step 4 of 4, **Sign in**. The connection now exists, so if you choose **Cancel** here or close the page, it stays in your list as **Needs sign-in**. Open it to carry on.

1. Choose **Sign in with Google ↗**. A new tab opens. (If you see only a **Sign in** button, choose it first.)
2. Pick the account that owns the project, and allow everything it asks for.
3. You land on a page that does not load. **This is expected.** Its address starts with `http://127.0.0.1:47814`.
4. Copy the whole address from the top of the browser.
5. Paste it into **Address of that page**, then choose **Finish**.

Why it does not load: after you sign in, Google sends your browser to an address on your own computer. Nothing is listening there. The address carries a one-time code, and pasting it gets that code to your wolf, even when the wolf runs on another machine. Do not share the address with anyone else.

The console then says **Google is connected**. The tools for what you chose are on. Choose **See what … may do** to turn any of them off.

### If the permissions are wrong

If Google gives more or fewer permissions than you chose, the sign-in is not saved. The console names the difference. A sign-in that already worked keeps working.

- **Not granted:** choose **Sign in again** and leave every box ticked.
- **Granted but not asked for:** remove your project's access at [Google's permissions page](https://myaccount.google.com/permissions), then choose **Sign in again**. Removing it also signs out your other wolves that use the same project.

If a working sign-in is later renewed with different permissions, the wolf stops using it and the connection shows **Needs sign-in**.

## Change the access

You cannot edit it. Disconnect Google, then add it again with the other choices. Your saved project is reused.

## Sign out

**Sign out** turns the connection off, removes its tools and your choices, and deletes the wolf's copy of the sign-in now, or when it next comes online. If no other wolf of yours uses Google, the wolf also asks Google to revoke the access. If another one does, the access at Google stays.

The connection stays in the list. Open it and choose **Sign in** to use it again. **Every tool then starts off.**

## Where your credentials are kept

| What | Where | Who can read it |
|---|---|---|
| Client ID and Client Secret | On the hub, in a file only the hub's user can read. A copy goes to each wolf that signs in. | The hub program, that machine's administrators, anyone with its backups, each of those wolves and its shell. The console never shows the secret again. |
| The sign-in (Google's tokens) | On the wolf's own machine. Not on the hub. | The wolf, its shell, other wolves on that machine that run as the same user, and that machine's administrators and backups. |

Google says a Desktop app [cannot keep its client secret confidential](https://developers.google.com/identity/protocols/oauth2/native-app). Still, do not share it.

## The risk

Anyone can send you an email or a calendar invitation. The text in it can try to give your wolf orders, and the wolf may follow them.

A wolf has a shell and network access. **Nothing here stops it from leaking what it reads.**

The shell can also reach the sign-in itself. Used directly, it skips the wolf's tools, their settings and the asking. With **Read and draft**, it could change or delete your drafts, including ones you wrote yourself. In a separate test of the permissions alone, with a real account, Google refused to send mail with them. With **Add and move events**, that could include inviting people, which emails them, and deleting events. The read-only choices give a sign-in that cannot write.

The console labels this **Not protected**. It means that the wolf's shell can read this sign-in, and so can other wolves on that computer that run as the same user. The [locked helper](../packages/helper/install.md) (not offered to users yet), which keeps service keys outside the wolf's account, does not take Google connections. If you connect, use an account that holds nothing sensitive, or pick the read-only choices.

## Disconnect and revoke

**Disconnect**, then **Confirm: disconnect Google**, turns the connection off at once. The wolf deletes its copy of the sign-in now, or when it next comes online.

If no other wolf of yours uses Google, the access is also revoked at Google. If another one does, there is a box, **Also revoke (signs out your other wolves)**. It is not ticked, and the access at Google stays unless you tick it.

The console does not say whether Google confirmed a revoke after a disconnect. To be sure, check [the permissions page](https://myaccount.google.com/permissions) ([help](https://support.google.com/accounts/answer/13533235)). The hub only knows its own wolves, not other places where you used the same project.

**Revoking at Google signs out every wolf that uses the same account and project.**

If you think a sign-in has leaked, revoke at Google. Disconnecting alone may not be enough.

### If the secret has leaked

1. In your Google project, make a new client secret and delete the old one. Revoke the access on the permissions page too.
2. In the console, disconnect Google from one wolf and add it again. On step 1, choose **Use a different project**, then save the Client ID and the new secret.
3. Sign in again on every other wolf that uses Google.

The console has no button that only removes the saved secret. It is in `google-client/client.json` in the hub's data folder.

## Limits

- You can block Google tools for all your wolves with `serviceBlocks` in the hub's `pack.yaml`: `https://gmail.googleapis.com` blocks the Gmail tools, and `https://www.googleapis.com` blocks the whole connection. See [connections](connections.md). A block stops the wolf's tools, not its shell.
- Loops, and anything started from them, cannot use services.
- No hub, no services: the wolf asks the hub for your rules before every call.
- Your main calendar only.
- Attachments are not opened or added. The wolf sees their names.
- Drafts the wolf writes are plain text. It also cannot change a draft that has a Reply-To address.
- If you edit a draft while the wolf is changing it, your edit can be lost.

## Troubleshooting

| Problem | What to do |
|---|---|
| The console says **Google needs a Wolfpack hub** | Set up a hub first. |
| Google says `client_user_mismatch` | Sign in with the account that owns the project. |
| The console says Google did not accept the Client ID or Secret | Choose **Enter the Client ID and Secret again** and copy both from the same client. Check the project ID at the top of Google's page. |
| The console says the sign-in code was used or has expired, or the address is from another or an older sign-in | Choose **Sign in again** and paste the new address. |
| The wolf gets a 403 saying an API is not enabled | [Turn on the APIs](#turn-on-the-apis) in the same project. Wait a few minutes. |
| The connection shows **Needs sign-in** | Sign in again. Google ends a sign-in if you revoke it, change your password (with Gmail), or do not use it for six months. See [Google's list](https://developers.google.com/identity/protocols/oauth2#expiration). |
| The sign-in stops after 7 days | The project is External and in Testing. Make a new project in Personal mode. |
| The wolf says it is waiting for your OK | Open **Approvals** and decide. It expires after 24 hours. |
