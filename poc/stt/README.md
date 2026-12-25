# Offline bilingual caption trial

Run `node poc/stt/bundle.mjs > "${TINGYI_PRIVATE_DIR:?}/stt-demo.html"` from the repository root, choosing an output path outside the checkout. Open the resulting file in a modern browser that supports Compression Streams. Choose a caption engine while idle, start the demonstration, then step through the six synthetic messages. Stop before switching engines. Preference persistence on file URLs depends on the browser.

The demo feeds synthetic V2VT events or compressed STT JSON into the same row merger. All task operations are simulated. The page cannot contact a provider, access credentials or capture audio. It is separate from the production build.

Run `node --test tests/stt.test.ts` to exercise decoding, filtering, paired updates and task cleanup. The browser checks run with `npm run test:ui` after a build.

The trial assumes that each STT update represents a sentence snapshot, text fragments preserve spacing and timestamps can identify older revisions. Validate these assumptions against authorized service output before integration. Live use also requires server-side authentication, verified stop permissions and independent supervision.
