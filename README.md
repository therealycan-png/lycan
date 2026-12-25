# Lycan

A free AI whiteboard tutor that talks while it draws, step by step. It can teach you from your own Markdown notes, you can write on the same board, and it has a mock research-defense panel.

**Open it:** https://therealycan-png.github.io/lycan/ (Android: Chrome menu → *Add to Home screen*. iPad: Safari Share → *Add to Home Screen*.)

- Ask by typing, photo or voice (up to 1 minute, voice needs Gemini)
- **Tutor:** add notes (`.md`, `.txt` or PDF) or type a topic. Lycan makes a plan, teaches one small idea at a time on the board, asks a question, and adapts to your answer. Open the side panel to read your notes and tap **Teach me** on any heading
- Pen, highlighter, eraser, undo and redo. Tap the pen again for colours and thickness
- Lasso: circle anything, then **Ask about this** or **Delete**. The picture includes your handwriting and the worksheet under it
- Add a worksheet or photo to the board with the picture button, then write on it
- With a stylus, your finger and palm only move the board. Change this in Settings
- Defense mode: upload your paper as a PDF and answer a practice panel
- Replay a lesson, read it in the side panel, or export the board as a PDF

## Saving

Boards save on your device by themselves, also offline. Clearing Chrome's site data for this page deletes them. To be safe, open **Saved boards → Save a backup file** now and then, or set up the Google Drive copy below. Restoring a backup never replaces a newer board.

## AI keys

Lycan needs a free Gemini API key from https://aistudio.google.com/apikey. When its free limit runs out, Lycan tries Gemini Lite on the same key, because Google counts each model separately. Optional backups: Groq, OpenRouter, Cerebras. On OpenRouter, Lycan only picks models marked free.

**No key is in this repository.** Each person pastes their own key in Settings. It stays in that browser and is sent only to that AI provider. Anyone who can unlock your device and open the app could read it, so use free keys with no billing attached, and never paste a key in a chat or an issue.

## Google Drive copy (optional, free)

1. Go to https://console.cloud.google.com/ → create a project named **Lycan**.
2. **APIs & Services → Library** → search **Google Drive API** → **Enable**.
3. **APIs & Services → OAuth consent screen** → External → app name *Lycan*, your email → Save. Under **Audience/Test users**, add your Gmail.
4. **APIs & Services → Credentials → Create credentials → OAuth client ID** → type **Web application** →
   *Authorized JavaScript origins*: `https://therealycan-png.github.io` → Create.
5. Copy the **Client ID** (ends in `.apps.googleusercontent.com`), paste it in Lycan's Settings → **Connect Google Drive**.

Tutor notes are saved inside their board, so they are copied too. Boards go to a **Lycan Whiteboards** folder, one subfolder per board. Google asks you to sign in again about every hour. Deleting a board in Lycan moves its Drive copy to the Drive trash.

## For developers

Static site, no build step. `js/main.js` joins the parts: `ai.js` (providers, retries, streaming), `lesson.js` (reads the answer as it arrives), `tutor.js` (tutoring rules, plan and score), `notes.js` (Markdown), `board.js` and `ink.js` (drawing), `snapshot.js` (pictures), `store.js` and `drive.js` (saving).

```bash
npm test
```

```bash
npm run test:browser
```

After changing any app file, run this so installed copies notice the update:

```bash
npm run stamp
```

The browser tests need Playwright and use simulated AI providers, so they cost nothing.
