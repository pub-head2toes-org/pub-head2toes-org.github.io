# Insta's bridge on Northern

`bridge.html` is the one page of Insta that runs on Northern, at
`https://pub.eastblue.stream/insta-app/bridge.html`. Insta asks it to post and
load pictures, by `postMessage`: from Insta's own host the browser lets it
neither read Northern's answers (no CORS) nor read Northern's session cookie.

- Insta on `ns.eastblue.stream` - or any `*.eastblue.stream` - loads it in a
  **hidden iframe**. Same site as Northern, the iframe has Northern's cookie and
  the keys kept there. It shows over Insta only to sign in (Reg.html), with a
  Cancel bar. A site of `eastblue.stream` is trusted without asking.
- Insta anywhere else - and after an iframe that did not answer in 15 seconds -
  opens it in a **small window** of its own; there an iframe would be third-party,
  with neither. Such a site is asked about once: *Allow* or *Don't allow*.

It is not part of Northern's code. It is a **row in Northern's store**: Northern
serves a row by its extension, so `/insta-app/bridge.html` comes back as a page.
It is not part of Insta's app either: `sw.js` does not cache it, and Insta's own
server does not need to serve it.

## Putting it on Northern - once

Signed in to Northern, as the user who will own the bridge:

1. Open `https://pub.eastblue.stream/fs/get/keyboard.html`.
2. Paste the whole of `bridge.html` into the first big text box (`text`): that is what `post` and `put` send.
3. In the small box at the top (`clip`), type `post /insta-app/bridge.html?isPublic=true` and press **Ctrl+Enter**.

The answer shows in the second big text box: `{"status":"OK","path":"/insta-app/bridge.html"}`. Open
`https://pub.eastblue.stream/insta-app/bridge.html` to check: it says *Open
Insta, and post or load a picture from there.*

## Changing it later

Paste the new `bridge.html` the same way, and run (Ctrl+Enter in the top box):
`put /insta-app/bridge.html?isPublic=true`

Do not `post` again: on a path that is taken, a POST only files the new text
as `/insta-app/bridge.html/<n>`, and the page stays as it was.

## Who can change it

Only its owner: Northern takes a `PUT` only from the row's author, and keeps
the previous text as `/insta-app/bridge.html/<n>`. Anybody else's `POST` to
the path adds such a copy too, and never replaces the page.

What the bridge does, any page written on `pub.eastblue.stream` could do as
well: it shares their origin. So trusting `*.eastblue.stream`, and its "Allow" question for any other
site, keep other sites from using it, but it is not a wall against pages on Northern itself.
