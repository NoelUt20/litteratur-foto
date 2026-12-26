# Uppslag

Phone web app: photograph book pages, and each photo lands in a Google Doc, in order.
No text reading and no sign-in on the phone.

- The app (`index.html` and the `.js` files) is static and hosted on GitHub Pages.
- `script/` is a Google Apps Script web app that runs in the owner's Google account and adds the photos to the document.
- A photo is written to the phone's storage before the app says it is taken, and counts as sent only after the script has read it back from the saved document. Sending again never doubles a photo.
- A photo goes up in pieces through six uploads at a time, because Google limits the speed of each one. The pieces wait in the script's cache; photos are then added to the document in order, up to eight at once.
- `auto.js` and `page.js` take a page by themselves when it is whole, still, sharp and not one of the last two pages taken. The button always works too.
- A new part of the document starts after 90 photos, because Claude looks at the pictures only in PDFs of up to 100 pages. Claude reads only the text of a .docx, so give it a PDF.
- A photo is deleted from the phone in the same step as it is confirmed. Only counts, document names and the connection stay. Nothing goes to the photo library.

This repository is public. The connection link (script address and key) and photos must never be committed.

## Tests

`node --test test/*.test.js` (needs Playwright with Chromium). They run the real app and the real script against a stand-in for Google.

## Release

Change `VERSION` in `sw.js`. Changes to `script/` are pasted into the Apps Script project and deployed as a new version of the same deployment, which keeps the address. Deploy the script before the app when both change.

`connectPhone` puts the connection link in a private Google Doc. Fill in `WEB_APP_URL` in the editor first, not here.
