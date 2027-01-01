# Unreleased
- A complete desktop app for Windows, macOS and Linux: everything it stores is in its own encrypted files, not the browser's
- Desktop: open Word, Markdown and text files on your computer and save back to them; untouched parts of a Word file stay exactly as they were
- Desktop: files you open show among your pages, marked "On this computer"
- Desktop: "Keep a copy in my account" keeps an opened file backed up as an encrypted page in your account, with its sync state shown on the file, for one file or all of them
- Desktop: every page keeps a Word copy in Documents/Formstr Pages
- Word export keeps the formatting of paragraphs you didn't edit, pictures you add, links, underline, alignment and code
- Paragraphs with links in Word files can now be edited

# 1.1.0
- Real documents: switch any page to a page view with paper-sized sheets, page setup (size, orientation, margins, text styles), page breaks and an Add page button. Notes stay a continuous canvas, and page view fits phone screens
- Templates to start from: résumé, letterhead, cover letter, invoice, project brief, meeting notes, daily and weekly planners, journal and journal index
- Headers and footers on every page, with fields for page number, page count, date, time, title and author, plus different first page and odd/even pages. They carry through to PDF and Word exports
- Word (.docx) import and export: headers, footers, tables, images and page setup come across, and documents go back out as .docx or PDF
- Two-column layouts, editable accent colours, and links between your pages
- Pasting plain text now formats it as Markdown
- An Apps entry to jump between Form* apps
- Delete pages straight from their cards
- Large pages, imported Word files and their images are stored encrypted on Blossom instead of inside events
- Personal Markdown pages become rich documents when you save them
- Version history has been removed
- Fix: proofreading suggestions are parsed safely, closing an injection hole
- Fix: live collaboration now checks edit access and collaborator identity, and the editor stays read-only until a live session has connected
- Fix: the first save of a new draft is always kept
- Fix: page setup and inline font changes take effect immediately

# 1.0.0
- Multi-writer sharing: turn a page into a live, collaborative document. Invite specific editors, or open it up so anyone with the link can edit — and watch changes appear as they're typed
- Custom fonts: upload your own font files (.woff2, .woff, .ttf, .otf) and use them in any page
- A redesigned Share dialog with clear view/edit access, one-tap copy, and editor management
- Fix: view-only share links now open reliably — they could previously fail with "Document not found"
- Fix: rotating a view link now actually revokes the old one
- Fix: the Share dialog no longer closes on its own after you generate a link
- Fix: an unsaved draft is no longer lost when you log in or reload

# 0.10.1
- Fix: the home screen no longer scrolls sideways on phones — long page titles and tags wrap instead of widening the page
- Fix: the Android back gesture now returns to the previous screen (for example, from a page back to your pages) instead of closing the app

# 0.10.0
- A fresh look: the app has been redesigned end to end — pages grid, editor and settings
- New app logo
- Faster, more reliable syncing: notes are cached on your device first and synced through your relays, so the app opens instantly and keeps working offline
- Back up all your pages to a single .zip of Markdown files, and import .md files or a .zip back in — with the option to keep imported pages on this device only
- See which relays hold each page (from its card or the editor) and re-broadcast with one tap when none of them do

# 0.9.8
- Add multi-account support with NIP-49 encrypted key login and QR sign-in
- Add inline comments — comment on selected text, resolve threads, with highlight anchoring and outdated-comment detection
- Add audio transcription (Whisper) for voice notes
- Fix avatar display
- Fix unnecessary share-link rotation — existing view links are now reused instead of being regenerated every time the share dialog opens

# 0.9.6
- Add tables
- Add indents on regular text
- Fix apk image issues

# 0.9.5
- Add forms in pages (interoperable with forstr.app)
- Add / shortcut
- add local search in documents
- Fix transperancy in sharing.
- Move from list event to metadata event

# 0.9.3
- Comments UI fix on mobile
- Sort by recent
- Fix view-key sharing issues on mobile

# 0.9.2
- Add comments to shared documents to allow users to discuss and collaborate on shared notes, enhancing communication and teamwork within the app.
- Randomize theme until user selects one.

# 0.9.1

= Fix Sharing urls

# 0.9.0

- Add device only pages when you don't wish to sync with relays.
- Fix Shared docs showing up in personal pane
- Add visited docs to keep track of docs in this session

# 0.8.0
- Fixed issues with delete
- Fixed sharing transperancy
- Added a local trash before final delete

# 0.7.0
- Added upload images/videos & files to blossom servers! 
- Show images and videos in-line, Files can be downloaded.
- Fix View-only sharing bug, Where original authors could not edit view-only shared notes.

# 0.5.0
- Added Tags for pages, allowing users to categorize and organize their notes more effectively.
- Added relay hints to notes for better visibility.
- Fixed Delete

# 0.2.0

- Offline first: Store Notes encrypted, on device

# 0.1.1

- Fix Amber issues for users on old apps
