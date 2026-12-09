import { findLines } from "../layout/pages.js";

function normalizeCombinedArgs(args) {
  if (args.length === 0) return { members: [], at: undefined };
  const first = args[0];
  if (Array.isArray(first)) return { members: first, at: args[1] };
  const isMember = value => value && typeof value === "object" &&
    ("story" in value || "state" in value);
  if (isMember(first) && isMember(args[1])) {
    return { members: [first, args[1]], at: args[2] };
  }
  // Positional story/state pairs: signPair(storyA, stateA, storyB, stateB, at)
  if (first && typeof first === "object" && Array.isArray(first.blocks)) {
    return {
      members: [{ story: first, state: args[1] }, { story: args[2], state: args[3] }],
      at: args[4]
    };
  }
  return { members: [], at: first };
}

export class ProofShelf {
  constructor(limit = 25) {
    this.limit = limit;
    this.sequence = 0;
    this.items = [];
    // Frozen combined (cross-page pair) sign-off samples, newest first.
    this.combinations = [];
  }

  findSigned(id, revision) {
    return this.items.find(item =>
      item.kind !== "combined" && item.id === id && item.revision === revision
    ) ?? null;
  }

  eligibility(story, state) {
    const edition = state?.edition;
    if (state?.error) return { ok: false, reason: "Layout stopped: " + state.error };
    if (!edition) return { ok: false, reason: "Wait for the first complete proof" };
    if (edition.id !== story.id || edition.revision !== story.revision) {
      return { ok: false, reason: "This proof is behind the manuscript" };
    }
    if (this.items.some(item => item.id === story.id && item.revision === story.revision)) {
      return { ok: false, reason: "This revision is already signed" };
    }
    return { ok: true, edition };
  }

  sign(story, state, at) {
    const result = this.eligibility(story, state);
    if (!result.ok) return result;
    const proof = Object.freeze({
      key: ++this.sequence,
      id: story.id,
      title: story.title,
      at,
      revision: story.revision,
      pageCount: result.edition.pages.length,
      edition: result.edition
    });
    this.items.unshift(proof);
    if (this.items.length > this.limit) this.items.pop();
    return { ok: true, proof };
  }

  /**
   * Commit one combined sign-off for a cross-page pair (or group) of
   * manuscripts in a single submission. Every member is validated before the
   * shelf changes, and missing members are registered together, so the rack can
   * never hold only part of the combination. A member that already has a
   * signed proof for the exact current revision is reused as-is and is not
   * registered a second time.
   *
   * Accepts either `signCombined([{ story, state }, ...], at)` or the
   * positional forms `signPair(memberA, memberB, at)` and
   * `signPair(storyA, stateA, storyB, stateB, at)`.
   */
  signCombined(...args) {
    const { members, at } = normalizeCombinedArgs(args);
    if (!Array.isArray(members) || members.length < 2) {
      return { ok: false, reason: "A combined sample needs two manuscripts" };
    }
    const stamp = at ?? Date.now();
    const plan = [];
    const seen = new Set();
    for (const entry of members) {
      const story = entry?.story ?? entry?.[0] ?? null;
      const state = entry?.state ?? entry?.[1] ?? null;
      if (!story || !story.id) {
        return { ok: false, reason: "A pair member is missing its manuscript" };
      }
      if (seen.has(story.id)) {
        return { ok: false, reason: "A combination must contain distinct manuscripts" };
      }
      seen.add(story.id);
      if (state?.error) return { ok: false, reason: "Layout stopped: " + state.error };
      const edition = state?.edition ?? null;
      if (!edition) {
        return { ok: false, reason: "Wait for the complete proof of “" + story.title + "”" };
      }
      if (edition.id !== story.id || edition.revision !== story.revision) {
        return { ok: false, reason: "“" + story.title + "” proof is behind the manuscript" };
      }
      plan.push({ story, state, edition, existing: this.findSigned(story.id, story.revision) });
    }
    // Validation is complete: the commit phase is synchronous and cannot fail
    // for a prevalidated member. Reused members keep their original shelf key.
    const parts = plan.map(entry => {
      if (entry.existing) return { proof: entry.existing, reused: true };
      const result = this.sign(entry.story, entry.state, stamp);
      if (!result.ok) throw new Error(result.reason);
      return { proof: result.proof, reused: false };
    });
    const combined = Object.freeze({
      key: ++this.sequence,
      kind: "combined",
      group: "cross-page-pair",
      at: stamp,
      title: plan.map(entry => entry.story.title).join(" × "),
      ids: Object.freeze(plan.map(entry => entry.story.id)),
      memberCount: plan.length,
      members: Object.freeze(parts.map(({ proof, reused }) => Object.freeze({
        key: proof.key,
        id: proof.id,
        title: proof.title,
        revision: proof.revision,
        pageCount: proof.pageCount,
        reused,
        edition: proof.edition
      })))
    });
    this.combinations.unshift(combined);
    if (this.combinations.length > this.limit) this.combinations.pop();
    return { ok: true, combined };
  }

  signPair(...args) {
    return this.signCombined(...args);
  }

  getCombined(key) {
    return this.combinations.find(item => item.key === key) ?? null;
  }

  removeCombined(key) {
    const index = this.combinations.findIndex(item => item.key === key);
    if (index < 0) return false;
    this.combinations.splice(index, 1);
    return true;
  }

  get(key) {
    return this.items.find(item => item.key === key) ??
      this.combinations.find(item => item.key === key) ?? null;
  }

  remove(key) {
    const index = this.items.findIndex(item => item.key === key);
    if (index >= 0) {
      this.items.splice(index, 1);
      return true;
    }
    return this.removeCombined(key);
  }
}

export class ProofNavigator {
  constructor() {
    this.pages = new Map();
    this.activeKey = null;
    this.key = null;
    this.edition = null;
  }

  open(id, edition, proofKey = null) {
    this.activeKey = proofKey;
    this.key = proofKey === null ? "draft:" + id : "signed:" + proofKey;
    this.edition = edition;
    this.set(this.pages.get(this.key) ?? 1);
  }

  get number() {
    return this.pages.get(this.key) ?? 1;
  }

  get count() {
    return this.edition?.pages.length ?? 0;
  }

  get page() {
    return this.edition?.pages[this.number - 1] ?? null;
  }

  set(number) {
    if (!this.key || !Number.isFinite(number)) return;
    this.pages.set(this.key, Math.min(this.count || 1, Math.max(1, Math.trunc(number))));
  }

  move(by) {
    this.set(this.number + by);
  }

  search(term) {
    if (!this.edition) return [];
    return findLines(this.edition, term);
  }

  forget(proofKey) {
    this.pages.delete("signed:" + proofKey);
  }
}

/**
 * Lifecycle of one cross-page pair submission. A combination is bound to the
 * manuscript revisions that were current when it was started; the two layouts
 * may finish in different frames, but the combination only becomes committable
 * when every member has its complete edition at its bound revision. Any edit
 * to a member while waiting makes the combination permanently void; the later
 * revision needs a freshly initiated combination.
 */
export const CombinationState = Object.freeze({
  waiting: "waiting",
  ready: "ready",
  signed: "signed",
  invalid: "invalid",
  cancelled: "cancelled"
});

function pairMemberDetail(state, bound) {
  if (!state) return "Queued for layout";
  if (state.error) return "Layout failed: " + state.error;
  if (state.target !== bound) return "Laying out revision " + state.target;
  if (state.phase === "layout" || state.phase === "ready") {
    return "Laying out " + state.progress.blocks + "/" + state.progress.total + " paragraphs";
  }
  if (state.edition && state.edition.revision !== bound) {
    return "Showing revision " + state.edition.revision + " while revision " + bound + " finishes";
  }
  return state.phase + "…";
}

export class PairCombination {
  constructor(token, ids, revisions, at) {
    this.token = token;
    this.ids = Object.freeze([...ids]);
    this.revisions = Object.freeze({ ...revisions });
    this.at = at;
    this.state = CombinationState.waiting;
    this.reason = null;
    this.combined = null;
    this.members = this.ids.map(id => ({
      id,
      revision: revisions[id],
      ready: false,
      detail: "Queued for layout"
    }));
  }

  get terminal() {
    return this.state === CombinationState.signed ||
      this.state === CombinationState.invalid ||
      this.state === CombinationState.cancelled;
  }

  invalidate(reason) {
    if (this.state === CombinationState.signed) return false;
    this.state = CombinationState.invalid;
    this.reason = reason;
    return true;
  }

  cancel(reason = "The combination was cancelled") {
    if (this.state === CombinationState.signed) return false;
    this.state = CombinationState.cancelled;
    this.reason = reason;
    return true;
  }

  markSigned(combined) {
    this.state = CombinationState.signed;
    this.combined = combined;
    this.reason = null;
    for (const member of this.members) member.ready = true;
  }

  evaluate(desk, coordinator) {
    if (this.terminal) return this.state;
    let allReady = true;
    for (const member of this.members) {
      const story = desk.get(member.id);
      const state = coordinator.get(member.id);
      const bound = member.revision;
      if (story.revision !== bound) {
        this.invalidate(
          "“" + story.title + "” was revised while the pair was waiting (revision " +
          bound + " → " + story.revision + "). Start a new combination for the later revision."
        );
        return this.state;
      }
      if (state?.error) {
        member.ready = false;
        member.detail = "Layout failed: " + state.error;
        allReady = false;
        continue;
      }
      const edition = state?.edition ?? null;
      if (state?.phase === "complete" && edition && edition.revision === bound) {
        member.ready = true;
        member.detail = "Revision " + bound + " · " + edition.pages.length +
          (edition.pages.length === 1 ? " page ready" : " pages ready");
      } else {
        member.ready = false;
        member.detail = pairMemberDetail(state, bound);
        allReady = false;
      }
    }
    this.state = allReady ? CombinationState.ready : CombinationState.waiting;
    this.reason = null;
    return this.state;
  }
}

/**
 * Drives pair combinations against the shared EditDesk, PreviewCoordinator and
 * ProofShelf. Subscribes to manuscript edits (voiding the active combination
 * when a member changes) and preview events (re-evaluating readiness as each
 * member's layout completes, possibly in a different frame).
 *
 * With `autoCommit: true` (used by the studio panel) a ready barrier commits
 * immediately so one submission yields the combined sample; tests and other
 * callers can instead call `commit()` explicitly after draining frames.
 */
export class PairSigning {
  constructor(a, b, c, options = {}) {
    // Canonical wiring is (desk, coordinator, shelf, options); also accept
    // (shelf, desk, coordinator) used by some callers.
    let desk = a;
    let coordinator = b;
    let shelf = c;
    if (a instanceof ProofShelf) {
      shelf = a;
      desk = b;
      coordinator = c;
      options = options ?? {};
    }
    this.desk = desk;
    this.coordinator = coordinator;
    this.shelf = shelf;
    this.now = options.now ?? (() => Date.now());
    this.autoCommit = options.autoCommit ?? false;
    this.token = 0;
    this.active = null;
    this.result = null;
    this.listeners = new Set();
    this.stopDesk = desk.subscribe(event => {
      if (event.type !== "edit" || !this.active) return;
      const combination = this.active;
      if (combination.terminal || !combination.ids.includes(event.id)) return;
      const title = event.next?.title ?? event.id;
      if (combination.invalidate("“" + title + "” was edited after the combination started; " +
        "this combination is void. Start a new combination for the revised proof.")) {
        this.emit("invalidated", combination);
      }
    });
    this.stopPreview = coordinator.listen((event, state) => {
      if (!this.active || !this.active.ids.includes(state.id)) return;
      this.refresh();
    });
  }

  listen(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  emit(type, combination, extra = {}) {
    const event = { type, at: this.now(), ...extra };
    for (const listener of [...this.listeners]) listener(event, combination);
  }

  begin(ids, at = this.now()) {
    const requested = [...new Set(Array.isArray(ids) ? ids : [])];
    if (requested.length !== 2) {
      return { ok: false, reason: "Choose exactly two manuscripts for the cross-page pair" };
    }
    for (const id of requested) {
      try {
        this.desk.get(id);
      } catch {
        return { ok: false, reason: "Unknown manuscript " + id };
      }
    }
    if (this.active && !this.active.terminal) {
      this.active.cancel("Replaced by a new combination");
    }
    const revisions = Object.fromEntries(requested.map(id => [id, this.desk.get(id).revision]));
    const combination = new PairCombination(++this.token, requested, revisions, at);
    this.active = combination;
    this.result = null;
    this.emit("begun", combination);
    this.refresh();
    return { ok: true, combination };
  }

  refresh() {
    const combination = this.active;
    if (!combination) return null;
    const previous = combination.state;
    combination.evaluate(this.desk, this.coordinator);
    const next = combination.state;
    this.emit("update", combination, { previous });
    // Evaluation (driven by a coordinator event) can be the first path to
    // notice the bound revision changed; emit the lifecycle event exactly once
    // so listeners such as the studio panel announce the void regardless of
    // listener ordering between the desk and coordinator subscriptions.
    if (previous !== CombinationState.invalid && next === CombinationState.invalid) {
      this.emit("invalidated", combination);
    }
    if (this.autoCommit && next === CombinationState.ready) {
      this.commit();
    }
    return combination;
  }

  commit(at = this.now()) {
    const combination = this.active;
    if (!combination) return { ok: false, reason: "Start a pair combination before signing" };
    if (combination.state === CombinationState.invalid) {
      return { ok: false, reason: combination.reason, invalid: true };
    }
    if (combination.state === CombinationState.cancelled) {
      return { ok: false, reason: combination.reason };
    }
    combination.evaluate(this.desk, this.coordinator);
    if (combination.state !== CombinationState.ready) {
      return { ok: false, reason: "Both current full proofs must be complete before the pair can be signed" };
    }
    const members = combination.ids.map(id => ({
      story: this.desk.get(id),
      state: this.coordinator.get(id)
    }));
    const result = this.shelf.signCombined(members, at);
    if (!result.ok) {
      this.emit("blocked", combination, { result });
      return result;
    }
    combination.markSigned(result.combined);
    this.result = result;
    this.emit("signed", combination, { combined: result.combined });
    return result;
  }

  cancel() {
    const combination = this.active;
    if (!combination) return { ok: false, reason: "No active combination" };
    const ok = combination.cancel();
    if (ok) this.emit("cancelled", combination);
    return { ok };
  }

  close() {
    this.stopDesk();
    this.stopPreview();
    this.listeners.clear();
  }
}

export const PairSigner = PairSigning;
export const CombinedSigning = PairSigning;
export const PairCombinationState = CombinationState;
