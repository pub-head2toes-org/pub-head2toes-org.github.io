# Howto

Sign in to Northern first (`/fs/get/reg/Reg.html`); a visitor who is not signed in is sent there and back.

Test in local:
```
https://localhost:9443/fs/get/pwa/zine/index.html
https://localhost:9443/fs/get/pwa/zine/index.html?issue=current
```

A new issue `<name>` is two files: `maps/<name>.png` (the floor) and `objects/<name>.json` (what stands on it - see `objects/current.json`).

## Admin: setting up an issue (UPDATE_1)

Open `https://zine.eastblue.stream/admin` (it redirects to `admin.html`; locally
`https://localhost:9443/fs/get/pwa/zine/admin.html`). Sign in to Northern first.

1. Name the issue (letters, digits, `-`, `_`), or pick a saved one.
2. Upload its images. The floor should be 5000 x 5000 px.
   A new issue can instead start from a copy of the bundled `current` issue.
3. Choose the floor, add objects, and place them: tap one in the preview, then
   tap the floor where it goes (or drag it with a mouse). The JSON can be edited by hand too.
4. Save, then open the issue with `index.html?issue=<name>`.

Everything is stored in the Northern DB, readable by everybody and writable only by whoever wrote it:

```
/zine/<issue>/map.json       { "image": "<name>", "saved": <ms> }
/zine/<issue>/objects.json   { "objects": [ { "id", "src", "x", "y", "type", "w", "h", "footprint" } ] }
/zine/<issue>/img/<name>     the image as base64 text
```

The gallery reads an issue from the DB when `map.json` is there, and from
`maps/` + `objects/` otherwise.
