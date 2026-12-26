# TingYi

TingYi translates nearby speech into live captions in a desktop or mobile browser. Access defaults to the owner, who can also allow specific GitHub users. Open the tool, choose the source and target languages, then select **Start Translation**. The default direction is English (US) to Simplified Chinese. The interface starts in English and can switch to Simplified Chinese independently of the caption languages.

## Choose an engine

In **Settings → Translation engine**, choose **Agora V2VT** (default) or **Agora STT** before starting. Both share the [STT language catalog](https://docs.agora.io/en/realtime-media/speech-to-text/reference/supported-languages). Search the toolbar by English name, Chinese name or code. Pick one input and one output. Use the swap button to reverse a fixed direction. The same browser remembers the pair across engine changes.

**Auto** is an input choice for either engine. The app sends it directly. If the provider rejects Auto or a particular direction, choose a specific source or another pair and try again. Finish a task before changing engines or languages. Resuming a saved task uses its original engine and direction.

STT uses the same microphone and bilingual reader. Enable Real-Time Speech-to-Text on the Agora project before use. Transcription and translation are billed separately by Agora. Switching engines alone starts no task.

## Personal vocabulary

Open the vocabulary section below the engine in **Settings**. Enter recognition keywords or phrases one per line. V2VT also accepts translation terms, one `source=translation` pair per line, and free-form context. STT shares the keywords and leaves the other saved fields intact. Enable the fields you want and select **Save**. To remove a field, select **Clear** and save again.

This browser stores the saved vocabulary separately for each signed-in account. Enabled fields are sent to Agora for the next new translation and retained in its request snapshot for diagnostics. Default diagnostic reports exclude that snapshot. Provider limits and language availability still apply. Use separate browser profiles on shared devices.

## Try it locally

Use Node 24, npm and a current installation of Google Chrome.

1. Run `npm ci --ignore-scripts`.
2. Run `npm run build` and `npm start`.
3. Open [the local page](http://127.0.0.1:4173). **Test microphone** stays local. Translation is unavailable until a protected service is configured.

**Original** and **Translation** can be shown together or independently. Both sides are saved even when hidden. Scroll back to read earlier lines and select **Back to latest** to follow the speaker again. **Stop Translation** releases the microphone immediately and checks remote termination separately.

With both languages visible, use **Stacked** (default) or **Side by side** next to **Aa**. Side by side puts each original on the left and its translation on the right. The browser remembers the layout for live captions and history. Narrow screens and larger captions may temporarily use the stacked layout. Showing just one language uses the full text width.

The grouping menu beside **Aa** controls how live captions flow. **Paragraphs** (default) uses pauses, punctuation, and leading spaces to keep related turns together. **Short groups** keeps the previous compact grouping of up to three short turns. **Sentences** gives each engine turn its own row and updates drafts in place. Switch during translation without restarting. The browser remembers this choice separately from the bilingual layout.

Live captions use the full reading area without timestamps. When the screen fills, the reader scrolls several lines at once to leave room for incoming text. When you stop or open a saved translation, each sentence appears separately with its own timestamp.

In **Settings**, choose the interface language and adjust the interface text size from 75% to 125%. Use **Aa** in the toolbar to size captions separately. Both preferences are saved in this browser.

On desktop, drag the sidebar divider to resize it or double-click to restore its automatic width. With the divider focused, use the arrow keys to resize and Enter to reset. The sidebar button at the top left hides or restores the sidebar. The **Settings** icon stays in the bottom-left corner in either state.

On desktop, open **Diagnostics** at the top right. On a phone, open the menu first. In **History**, select **⋯** beside a record to rename it or delete it without opening it. Deleting a finished record requires confirmation and removes its captions from this browser.

**Diagnostics → Start request body** shows the captured JSON and Join API URL for the current translation's latest start in separate code blocks. Each block has a copy button in its top-right corner. Only credential fields such as keys, tokens, secrets and passwords are masked. Other values, including channel names, UIDs, vocabulary and provider options, remain visible. Older snapshots keep the masking applied when they were captured. Default diagnostic reports exclude the snapshot and URL.

**Diagnostics → Join API Response** shows the provider's original HTTP status, elapsed time, request ID when available, and response body with credentials masked. Copy the body or request ID separately. These details are excluded from the default report. Later cleanup calls do not replace the original response.

**History → Clear all** permanently removes all local translation records and captions in this browser profile, including interrupted sessions and tasks still being cleaned up in the background. Finish live sessions and save pending changes first. Review the count before confirming. Clearing history leaves your preferences and vocabulary intact. It cannot stop a remote task or confirm the end of billing.

## Data and limitations

Audio goes directly to Agora during a translation. The application does not save a recording. Bilingual text stays in IndexedDB on this browser and origin. Clearing site data, storage eviction, private browsing or switching browsers can make history unavailable. The service retains limited management data for individual task recovery. A closed or frozen page cannot recover speech it did not capture.

Keep the page visible on mobile. The operating system can suspend input or release the screen wake lock. After an interruption, use **Resume translation** to continue the same record. Do not assume a remote task has stopped while the application still shows a warning.

## Development

- `npm run check` runs type checks, unit tests, local Worker tests and the production web build.
- `npm run test:ui` checks the built site with isolated browser fixtures. It neither records audio nor contacts the translation service.
- `npm run bundle` checks Worker packaging without publishing.
- `npm run test:browser` runs a local synthetic input check against the running loopback server.

The development server is only for loopback use. Never expose it through a tunnel. Production can use GitHub login on Workers Free without a Zero Trust subscription. The Worker protects the app, static assets and APIs. See [Operations](docs/operations.md) for registration, private bindings and release setup. All authorized users share the same translation service bill. History stays in the browser profile, so use separate profiles on shared devices.

See [Architecture and behavior](docs/architecture.md) and [Validation](docs/validation.md).
