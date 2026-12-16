# Local Two-Origin SDK Demonstration Fixtures

These controlled demonstration files test the Batch 04 lightweight tracking SDK (`/sdk/v1/tps-utm.min.js`) locally without calling external domains or analytics services:

- **Origin A (Landing Page):** `http://localhost:3000/demo-fixtures/landing.html?utm_source=google&utm_medium=cpc&utm_campaign=batch04_demo&iframe_origin=http://127.0.0.1:3000`
- **Origin B (Embedded Form):** `http://127.0.0.1:3000/demo-fixtures/iframe-form.html`

Because `http://localhost:3000` and `http://127.0.0.1:3000` are distinct browser origins, opening Origin A with `?iframe_origin=http://127.0.0.1:3000` exercises genuine cross-origin iframe UTM transfer, `data-src` promotion before initial navigation, bounded MutationObserver dynamic frame insertion, consent-gated storage persistence, and storage clearing upon revocation.
