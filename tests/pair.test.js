import test from "node:test";
import assert from "node:assert/strict";
import { EditDesk } from "../editor/desk.js";
import { manuscript } from "../editor/manuscript.js";
import { TextMeter } from "../layout/measure.js";
import { LayoutPlan } from "../preview/plan.js";
import { FrameDriver } from "../scheduler/driver.js";
import { PreviewCoordinator } from "../preview/coordinator.js";
import {
  CombinationState,
  PairCombination,
  PairSigning,
  ProofShelf
} from "../preview/proofs.js";
import * as pairEntry from "../preview/pair.js";

const story = (id = "a", title) => ({
  id,
  title: title ?? "Field note " + id,
  blocks: [
    { id: "h", role: "heading", text: "The news" },
    ...Array.from({ length: 22 }, (_, i) => ({
      id: "p" + i, role: "body", text: "Letters from a small town. ".repeat(5)
    }))
  ]
});

const meter = () => new TextMeter((font, text) => [...text].length * 8);

function readyState(storyValue, measure = meter()) {
  const plan = new LayoutPlan(storyValue, measure, 4);
  while (!plan.run({ now: () => 0, deadline: 1 })) {}
  const edition = plan.finish();
  return {
    id: storyValue.id,
    target: storyValue.revision,
    phase: "complete",
    error: null,
    progress: plan.progress,
    edition
  };
}

function stubCoordinator() {
  const states = new Map();
  const listeners = new Set();
  return {
    states,
    get(id) { return states.get(id) ?? null; },
    set(id, state) {
      states.set(id, state);
      const event = { type: "complete", id, revision: state.target };
      for (const listener of [...listeners]) listener(event, state);
    },
    listen(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    }
  };
}

const completeState = (id, edition) => ({
  id, target: edition.revision, phase: "complete", error: null,
  progress: { blocks: 1, total: 1, lines: 1, pages: edition.pages.length },
  edition
});

class ManualClock {
  constructor() {
    this.at = 0;
    this.serial = 0;
    this.callbacks = new Map();
    this.hiddenState = false;
    this.subscribers = new Set();
  }
  now = () => this.at;
  hidden = () => this.hiddenState;
  request = callback => {
    this.callbacks.set(++this.serial, callback);
    return this.serial;
  };
  cancel = token => this.callbacks.delete(token);
  subscribe = callback => {
    this.subscribers.add(callback);
    return () => this.subscribers.delete(callback);
  };
  advance = value => { this.at += value; };
  tick(gap = 16.7) {
    this.at += gap;
    const callbacks = [...this.callbacks.entries()];
    for (const [id, callback] of callbacks) {
      if (!this.callbacks.delete(id)) continue;
      callback(this.at);
    }
  }
  visibility(hidden) {
    this.hiddenState = hidden;
    for (const callback of this.subscribers) callback();
  }
  drain() {
    let rounds = 0;
    while (this.callbacks.size && rounds < 400) {
      this.tick();
      rounds++;
    }
    assert.ok(rounds < 400, "Work should have drained");
  }
}

test("Pair entry module re-exports the proof shelf API", () => {
  assert.equal(pairEntry.PairSigning, PairSigning);
  assert.equal(pairEntry.PairCombination, PairCombination);
  assert.equal(pairEntry.ProofShelf, ProofShelf);
  assert.equal(pairEntry.CombinationState, CombinationState);
});

test("Combined sign reuses an already signed member and registers the partner once", () => {
  const desk = new EditDesk([story("jia", "Jia estuary"), story("yi", "Yi bus")]);
  const shelf = new ProofShelf();
  const stateJia = readyState(desk.get("jia"));
  const stateYi = readyState(desk.get("yi"));

  // 甲 has already been signed through the existing single-proof entry.
  const first = shelf.sign(desk.get("jia"), stateJia, 0);
  assert.equal(first.ok, true);
  assert.equal(first.proof.key, 1);

  const result = shelf.signCombined(
    [{ story: desk.get("jia"), state: stateJia }, { story: desk.get("yi"), state: stateYi }], 10
  );
  assert.equal(result.ok, true, result.reason);
  const combo = result.combined;
  assert.equal(combo.kind, "combined");
  assert.equal(combo.group, "cross-page-pair");
  assert.deepEqual(combo.ids, ["jia", "yi"]);
  assert.equal(combo.key, 3); // jia proof #1, yi proof #2, combined sample #3
  assert.equal(shelf.sequence, 3);
  assert.equal(shelf.combinations.length, 1);

  // 甲 stays registered exactly once; 乙 is registered by the combination.
  assert.equal(shelf.items.filter(item => item.id === "jia").length, 1);
  assert.equal(shelf.items.filter(item => item.id === "yi").length, 1);
  assert.equal(shelf.items[0].id, "yi"); // newest individual proof first

  const [jiaMember, yiMember] = combo.members;
  assert.equal(jiaMember.reused, true);
  assert.equal(jiaMember.key, first.proof.key);
  assert.equal(jiaMember.revision, 1);
  assert.strictEqual(jiaMember.edition, stateJia.edition);
  assert.equal(yiMember.reused, false);
  assert.equal(yiMember.key, 2);
  assert.equal(yiMember.revision, 1);
  assert.strictEqual(yiMember.edition, stateYi.edition);
  assert.ok(yiMember.pageCount > 1);

  // The bundle is reachable through the shelf lookup and can be removed.
  assert.equal(shelf.get(combo.key), combo);
  assert.equal(shelf.getCombined(3), combo);
  assert.equal(shelf.remove(3), true);
  assert.equal(shelf.combinations.length, 0);
  assert.equal(shelf.get(3), null);
  // Removing the combined sample does not remove the member proofs.
  assert.equal(shelf.items.length, 2);
});

test("Combined signing validates every member before mutating the shelf", () => {
  const desk = new EditDesk([story("a"), story("b")]);
  const shelf = new ProofShelf();
  const stateA = readyState(desk.get("a"));

  const missing = shelf.signCombined(
    [{ story: desk.get("a"), state: stateA }, { story: desk.get("b"), state: null }], 1
  );
  assert.equal(missing.ok, false);
  assert.match(missing.reason, /complete proof/);
  assert.equal(shelf.items.length, 0);
  assert.equal(shelf.combinations.length, 0);

  // A stale edition (revision behind the manuscript) rejects the whole pair.
  desk.apply({ kind: "paragraph", blockId: "h", value: { text: "New B headline" } }, "b");
  assert.equal(desk.get("b").revision, 2);
  const bEditionR1 = readyState(manuscript(story("b"))).edition;
  const staleB = completeState("b", bEditionR1);
  const stale = shelf.signCombined(
    [{ story: desk.get("a"), state: stateA }, { story: desk.get("b"), state: staleB }], 2
  );
  assert.equal(stale.ok, false);
  assert.match(stale.reason, /behind the manuscript/);
  assert.equal(shelf.items.length, 0);
  assert.equal(shelf.combinations.length, 0);

  // The pair must name two distinct manuscripts.
  const duplicate = shelf.signCombined(
    [{ story: desk.get("a"), state: stateA }, { story: desk.get("a"), state: stateA }], 3
  );
  assert.equal(duplicate.ok, false);
  assert.match(duplicate.reason, /distinct/);
  assert.equal(shelf.items.length, 0);
});

test("Positional pair entry forms are accepted", () => {
  const desk = new EditDesk([story("a"), story("b")]);
  const shelf = new ProofShelf();
  const stateA = readyState(desk.get("a"));
  const stateB = readyState(desk.get("b"));

  const positional = shelf.signPair(desk.get("a"), stateA, desk.get("b"), stateB, 7);
  assert.equal(positional.ok, true, positional.reason);
  assert.deepEqual(positional.combined.ids, ["a", "b"]);

  const shelf2 = new ProofShelf();
  const memberForm = shelf2.signPair(
    { story: desk.get("a"), state: stateA },
    { story: desk.get("b"), state: stateB },
    8
  );
  assert.equal(memberForm.ok, true, memberForm.reason);
  assert.equal(shelf2.combinations.length, 1);
});

test("Pair barrier waits for both frames and never exposes a partial pair", () => {
  const desk = new EditDesk([story("a"), story("b")]);
  const shelf = new ProofShelf();
  const coord = stubCoordinator();
  const pair = new PairSigning(desk, coord, shelf);

  const begun = pair.begin(["a", "b"], 0);
  assert.equal(begun.ok, true);
  assert.equal(pair.active.state, CombinationState.waiting);
  assert.equal(shelf.items.length, 0);
  assert.equal(shelf.combinations.length, 0);
  assert.equal(pair.commit().ok, false); // not ready yet

  // First manuscript's edition lands in one frame.
  coord.set("a", completeState("a", { id: "a", revision: 1, pages: [{ number: 1 }] }));
  assert.equal(pair.active.state, CombinationState.waiting);
  assert.equal(pair.active.members[0].ready, true);
  assert.equal(pair.active.members[1].ready, false);
  assert.equal(shelf.items.length, 0); // the ready member is not signed alone

  // Second manuscript lands in a later frame; the barrier opens.
  coord.set("b", completeState("b", { id: "b", revision: 1, pages: [{ number: 1 }, { number: 2 }] }));
  assert.equal(pair.active.state, CombinationState.ready);
  const result = pair.commit(5);
  assert.equal(result.ok, true, result.reason);
  assert.equal(shelf.combinations.length, 1);
  assert.equal(shelf.items.length, 2);
  assert.equal(result.combined.members[0].pageCount, 1);
  assert.equal(result.combined.members[1].pageCount, 2);
  assert.equal(pair.active.state, CombinationState.signed);
  pair.close();
});

test("An edit while waiting voids the combination; later revisions need a new one", () => {
  const desk = new EditDesk([story("a"), story("b")]);
  const shelf = new ProofShelf();
  const coord = stubCoordinator();
  const events = [];
  const pair = new PairSigning(desk, coord, shelf);
  pair.listen(event => events.push(event.type));

  pair.begin(["a", "b"], 0);
  coord.set("a", completeState("a", { id: "a", revision: 1, pages: [{ number: 1 }] }));
  coord.set("b", completeState("b", { id: "b", revision: 1, pages: [{ number: 1 }] }));
  assert.equal(pair.active.state, CombinationState.ready);

  // Any revision change to either member kills this combination permanently.
  desk.apply({ kind: "paragraph", blockId: "h", value: { text: "Changed while waiting" } });
  assert.equal(pair.active.state, CombinationState.invalid);
  assert.match(pair.active.reason, /combination is void|revised while the pair was waiting/);
  assert.ok(events.includes("invalidated"));
  assert.equal(pair.commit().ok, false);
  assert.equal(shelf.combinations.length, 0);
  assert.equal(shelf.items.length, 0);

  // The later revision finishes laying out; the stale combination stays dead.
  coord.set("a", completeState("a", { id: "a", revision: 2, pages: [{ number: 1 }] }));
  pair.refresh();
  assert.equal(pair.active.state, CombinationState.invalid);

  // A freshly initiated combination binds the new revisions and can commit.
  const restarted = pair.begin(["a", "b"], 9);
  assert.equal(restarted.ok, true);
  assert.equal(pair.active.state, CombinationState.ready);
  const result = pair.commit(10);
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(result.combined.members.map(member => member.revision), [2, 1]);
  assert.equal(shelf.combinations.length, 1);
  pair.close();
});

test("Auto-commit fulfills the barrier without an explicit commit call", () => {
  const desk = new EditDesk([story("a"), story("b")]);
  const shelf = new ProofShelf();
  const coord = stubCoordinator();
  const events = [];
  const pair = new PairSigning(desk, coord, shelf, { autoCommit: true });
  pair.listen(event => events.push(event.type));

  pair.begin(["a", "b"], 0);
  coord.set("a", completeState("a", { id: "a", revision: 1, pages: [{ number: 1 }] }));
  assert.equal(pair.active.state, CombinationState.waiting);
  coord.set("b", completeState("b", { id: "b", revision: 1, pages: [{ number: 1 }] }));
  assert.equal(pair.active.state, CombinationState.signed);
  assert.ok(events.includes("signed"));
  assert.equal(shelf.combinations.length, 1);
  assert.equal(shelf.items.length, 2);
  pair.close();
});

test("PairSigning accepts the (shelf, desk, coordinator) wiring order", () => {
  const desk = new EditDesk([story("a"), story("b")]);
  const shelf = new ProofShelf();
  const coord = stubCoordinator();
  const pair = new PairSigning(shelf, desk, coord);
  pair.begin(["a", "b"], 0);
  coord.set("a", completeState("a", { id: "a", revision: 1, pages: [{ number: 1 }] }));
  coord.set("b", completeState("b", { id: "b", revision: 1, pages: [{ number: 1 }] }));
  assert.equal(pair.commit().ok, true);
  assert.equal(shelf.combinations.length, 1);
  pair.close();
});

test("End-to-end with the real coordinator: signed 甲 plus freshly laid 乙", () => {
  const desk = new EditDesk([story("jia", "At the tide line"), story("yi", "Night service")]);
  const clock = new ManualClock();
  const driver = new FrameDriver(clock);
  const preview = new PreviewCoordinator(desk, driver, meter());
  const shelf = new ProofShelf();
  preview.start();
  clock.drain();
  assert.equal(preview.get("jia").phase, "complete");
  assert.equal(preview.get("jia").edition.revision, 1);
  assert.equal(preview.get("yi").edition.revision, 1);

  // 甲 has already been racked via the existing single-proof entry.
  const jiaSigned = shelf.sign(desk.get("jia"), preview.get("jia"), 100);
  assert.equal(jiaSigned.ok, true);

  // 乙 just finished排完; the pair is initiated once and committed together.
  const pair = new PairSigning(desk, preview, shelf);
  const begun = pair.begin(["jia", "yi"], 200);
  assert.equal(begun.ok, true);
  assert.equal(pair.active.state, CombinationState.ready);
  const result = pair.commit(201);
  assert.equal(result.ok, true, result.reason);

  const combo = result.combined;
  assert.deepEqual(combo.ids, ["jia", "yi"]);
  const [jia, yi] = combo.members;

  // The already-signed 甲 version is used, not registered again.
  assert.equal(jia.reused, true);
  assert.equal(jia.key, jiaSigned.proof.key);
  assert.equal(shelf.items.filter(item => item.id === "jia").length, 1);
  assert.strictEqual(jia.edition, jiaSigned.proof.edition);

  // 乙 is registered exactly once as part of the same submission.
  assert.equal(yi.reused, false);
  assert.equal(shelf.items.filter(item => item.id === "yi").length, 1);

  // Both embedded editions are the current full layouts with real pages.
  assert.ok(jia.pageCount > 1);
  assert.ok(yi.pageCount > 1);
  assert.equal(jia.edition.pages[0].lines[0].text, "The news");
  assert.equal(yi.edition.pages[0].lines[0].text, "The news");
  assert.equal(shelf.combinations[0], combo);

  // The standalone duplicate sign of 甲 is still blocked by the old entry.
  assert.equal(shelf.sign(desk.get("jia"), preview.get("jia"), 202).ok, false);

  pair.close();
  preview.close();
  driver.dispose();
});

test("End-to-end edit-during-wait with real frames invalidates and re-pairs", () => {
  const desk = new EditDesk([story("a"), story("b")]);
  const clock = new ManualClock();
  const driver = new FrameDriver(clock);
  const preview = new PreviewCoordinator(desk, driver, meter());
  const shelf = new ProofShelf();
  preview.start();

  const pair = new PairSigning(desk, preview, shelf);
  const lifecycle = [];
  pair.listen(event => lifecycle.push(event.type));
  pair.begin(["a", "b"], 0);
  assert.equal(pair.active.state, CombinationState.waiting);
  assert.equal(shelf.items.length, 0);

  // A revision lands while the pair is still waiting across frames. In the real
  // wiring the coordinator's synchronous "queued" event re-evaluates before
  // PairSigning's own desk listener runs; the transition must still emit
  // "invalidated" exactly once so UI listeners announce the void.
  desk.apply({ kind: "paragraph", blockId: "h", value: { text: "Mid-wait headline" } });
  assert.equal(pair.active.state, CombinationState.invalid);
  assert.equal(lifecycle.filter(type => type === "invalidated").length, 1,
    "expected exactly one invalidated event, got " + lifecycle.join(","));

  clock.drain();
  assert.equal(preview.get("a").edition.revision, 2);
  assert.equal(preview.get("b").edition.revision, 1);
  assert.equal(pair.commit().ok, false);
  assert.equal(shelf.combinations.length, 0);
  assert.equal(shelf.items.length, 0);

  // The later revisions require a brand-new combination.
  const restarted = pair.begin(["a", "b"], 50);
  assert.equal(restarted.ok, true);
  assert.equal(pair.active.state, CombinationState.ready);
  const result = pair.commit(51);
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(result.combined.members.map(member => member.revision), [2, 1]);
  assert.equal(
    result.combined.members[0].edition.pages[0].lines[0].text,
    "Mid-wait headline"
  );
  assert.equal(shelf.items.filter(item => item.id === "a").length, 1);
  assert.equal(shelf.items.filter(item => item.id === "b").length, 1);

  pair.close();
  preview.close();
  driver.dispose();
});

test("PairCombination rejects a changed bound revision during evaluation", () => {
  const desk = new EditDesk([story("a"), story("b")]);
  const coord = stubCoordinator();
  const combo = new PairCombination(1, ["a", "b"], { a: 1, b: 1 }, 0);
  coord.set("a", completeState("a", { id: "a", revision: 1, pages: [{ number: 1 }] }));
  coord.set("b", completeState("b", { id: "b", revision: 1, pages: [{ number: 1 }] }));
  assert.equal(combo.evaluate(desk, coord), CombinationState.ready);
  desk.apply({ kind: "paragraph", blockId: "h", value: { text: "Another change" } }, "b");
  assert.equal(combo.evaluate(desk, coord), CombinationState.invalid);
  assert.match(combo.reason, /b/);
  // Terminal states do not resurrect.
  assert.equal(combo.evaluate(desk, coord), CombinationState.invalid);
});
