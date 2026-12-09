# FrameQueue

FrameQueue is a browser workbench for preparing page proofs. Editing creates a new manuscript revision. Measuring and laying out paragraphs, installing the current proof, and preparing signed print pages share the Chromium main thread. The frame trace shows where each priority spends time.

## Start on Windows

Use Node.js 22 or newer and npm. FrameQueue has no third-party package dependencies. The app and browser probe use loopback.

```powershell
npm ci
npm run build
npm start
```

Open http://127.0.0.1:4343 in Chrome or Edge. Set `FRAMEQUEUE_PORT` before starting to choose another port. The build validates JavaScript and emits the native ES module graph with a file manifest in `dist/`.

## Try the issue

1. Choose a story and edit a paragraph. The live proof shows the last completed revision while the new one lays out. Open **Paper settings** to change type size or page dimensions.
2. Turn a page or search for a line. When **Sign current proof** is enabled, sign the edition to retain those pages. Try another edit and use the edition picker to return to the signed copy.
3. Open **Cross-page pair · 跨页对稿组合签样** at the bottom of the proof panel. Choose a preset cross-page group (for example *At the tide line × The evening allotment*) or choose any two manuscripts as 甲/乙. One **Sign combined pair** submission starts a combination bound to both current revisions: it waits at the barrier until *both* current full editions (整版) are complete, even when the two layouts finish in different scheduler frames, and only then commits one combined sample with both page editions — the signed-proof shelf never receives just one member. If one manuscript was already signed at its exact current revision (for example sign 甲 with **Sign current proof** first), the combination references that existing proof, keeps its sequence key, marks the member `reused`, and does not register it a second time; the partner is registered once as part of the same submission. Editing, undoing, or redoing either member while the combination waits bumps its revision and permanently voids that combination (the status shows the bound → current revision and the button becomes **Start a new combination**); editions of the stale revisions that finish later are not committed, and the later revisions require a freshly initiated pair. The **Combined samples** picker reopens each pair as two side-by-side page panes with independent pagination and reuse/new-registration labels; removing a combined sample removes only the bundle, leaving its member proofs on the shelf.
4. Open **Print signed pages**, select a signed edition and a range, and prepare the pages. The print button becomes available when page assembly completes. After making another revision, use **Compare with a signed revision** to see where paragraphs moved or reflowed. The comparison runs at background priority and lets you jump to either edition.
5. In **Workload**, run **Competing stories** and observe the queue. Use **Pause layout** to hold work while making edits (a deterministic way to keep a pair waiting across revisions). Run main-thread pulses while layout is active to see opportunities missed. Try a pulse above 50 ms for the long-task observer.
6. Select a frame in **Frame trace** and look at its work, stop reason, and overlapping browser entries. **Download JSON** saves the current trace.

The trace labels refresh gaps as estimates. Browser first-paint entries describe startup and the long animation frame API covers long frames. A page checkpoint uses two successive rAF callbacks as evidence that the mounted page remained current across a rendering opportunity. Chromium's actual compositor events can be inspected separately in the browser probe. The app retains manuscripts and signed proofs in the current session.

## Check the baseline

```powershell
npm run check
```

The browser probe runs against the build with installed Chrome or Edge. Set `FRAMEQUEUE_CHROMIUM` to an executable path to override detection. Optional `FRAMEQUEUE_EVIDENCE` points at a JSON file for the measured output. The probe starts its own loopback server and ends its isolated headless browser after the check.

`npm test` runs the zero-dependency Node suites `tests/unit.test.js` (editing, layout, scheduler, signing, tracing) and `tests/pair.test.js` (atomic combined sign-off, cross-frame barrier, reuse without duplicate registration, and edit-during-wait invalidation with real coordinator frames).

The application starts at `studio/main.js`. Editor events reach `preview/coordinator.js`, which submits layout and commit work to `scheduler/driver.js`. `studio/proof-panel.js` installs a page and handles single-proof signing. `preview/proofs.js` holds the frozen signed-proof shelf, the atomic combined-pair registry and the `PairSigning` waiting/ready/signed/invalid lifecycle (also re-exported from `preview/pair.js`); `studio/pair-panel.js` renders the cross-page pair choices, barrier status, reuse badges and two-pane combined sample. `studio/print-panel.js` uses the same driver to prepare pages from signed editions. Browser entries and app timings are available in the trace panel.
