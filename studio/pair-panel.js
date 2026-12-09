import { CombinationState, PairSigning, ProofNavigator } from "../preview/proofs.js";
import { pairs as pairGroups } from "../samples/issue.js";
import { button, element, field, option } from "./dom.js";
import { paintPage } from "./proof-panel.js";

function liveMemberText(state, story) {
  if (!state) return "Queued for layout";
  if (state.error) return "Layout failed: " + state.error;
  if (state.phase === "layout" || state.phase === "ready") {
    return "Laying out " + state.progress.blocks + "/" + state.progress.total + " paragraphs";
  }
  if (state.edition && state.edition.revision !== story.revision) {
    return "Showing revision " + state.edition.revision + " · revision " + story.revision + " pending";
  }
  return state.phase + "…";
}

/**
 * Cross-page pair sign-off section appended to the proof panel. The two
 * manuscripts are chosen independently of the editor focus; one submission
 * starts a PairSigning combination that waits for both current editions and
 * commits the combined sample atomically (auto-commit when the barrier opens).
 */
export class PairPanel {
  constructor(root, controller, notify) {
    this.root = root;
    this.document = root.ownerDocument;
    this.controller = controller;
    this.desk = controller.desk;
    this.coordinator = controller.preview;
    this.shelf = controller.shelf;
    this.notify = typeof notify === "function" ? notify : () => {};
    this.signing = new PairSigning(this.desk, this.coordinator, this.shelf, {
      autoCommit: true,
      now: () => Date.now()
    });
    this.navigators = [new ProofNavigator(), new ProofNavigator()];
    this.panes = [];
    this.viewKey = null;
    this.renderedKey = null;
    this.build();
    this.stopSigning = this.signing.listen((event, combination) => this.onSigningEvent(event, combination));
    this.stopDesk = this.desk.subscribe(() => this.renderChoice());
    this.stopPreview = this.coordinator.listen(() => this.renderChoice());
    this.refreshHistory();
    this.render();
  }

  storyIds() {
    return [...this.desk.stories.keys()];
  }

  build() {
    const doc = this.document;
    this.group = element(doc, "select", { attributes: { id: "pair-group" } });
    this.group.addEventListener("change", () => this.onGroupChange());
    this.first = element(doc, "select", { attributes: { id: "pair-story-a" } });
    this.second = element(doc, "select", { attributes: { id: "pair-story-b" } });
    this.first.addEventListener("change", event => this.onChoiceChange(event));
    this.second.addEventListener("change", event => this.onChoiceChange(event));

    this.rows = [0, 1].map(index => {
      const role = element(doc, "span", {
        className: "pair-role",
        text: index === 0 ? "甲 · First" : "乙 · Second"
      });
      const title = element(doc, "strong", { className: "pair-member-title" });
      const state = element(doc, "span", { className: "small muted pair-member-state" });
      const badge = element(doc, "span", {
        className: "pair-reuse-badge",
        attributes: { hidden: "" }
      });
      const li = element(doc, "li", {
        className: "pair-member",
        attributes: { id: "pair-member-" + index }
      }, [role, title, state, badge]);
      return { li, title, state, badge };
    });
    this.memberList = element(doc, "ul", {
      className: "pair-members",
      attributes: { id: "pair-members" }
    }, this.rows.map(row => row.li));

    this.signButton = button(doc, "Sign combined pair", () => this.start(), {
      className: "primary",
      attributes: { id: "pair-sign" }
    });
    this.cancelButton = button(doc, "Cancel waiting combination", () => this.cancel(), {
      attributes: { id: "pair-cancel" }
    });
    this.status = element(doc, "p", {
      className: "small pair-status",
      attributes: { id: "pair-status", role: "status" }
    });

    this.history = element(doc, "select", { attributes: { id: "pair-history" } }, [
      option(doc, "", "Latest combined sample")
    ]);
    this.history.addEventListener("change", () => {
      this.viewKey = this.history.value ? Number(this.history.value) : null;
      this.renderedKey = null;
      this.renderView();
    });
    this.removeButton = button(doc, "Remove combined sample", () => this.removeView(), {
      attributes: { id: "pair-remove" }
    });
    this.stage = element(doc, "div", {
      className: "pair-stage",
      attributes: { id: "pair-stage" }
    });

    const body = element(doc, "div", { className: "pair-body" }, [
      element(doc, "p", {
        className: "small muted",
        text: "One submission signs both manuscripts' current full layouts as a paired sample. " +
          "The rack accepts the pair only after both revisions are complete (they may finish in " +
          "different frames); editing either manuscript while waiting voids this combination, and " +
          "an already signed revision is reused without being registered again."
      }),
      element(doc, "div", { className: "field-grid pair-choice-grid" }, [
        field(doc, "Pair group", this.group),
        field(doc, "First manuscript (甲)", this.first),
        field(doc, "Second manuscript (乙)", this.second)
      ]),
      this.memberList,
      element(doc, "div", { className: "button-row" }, [this.signButton, this.cancelButton]),
      this.status,
      element(doc, "div", { className: "button-row pair-history-row" }, [
        field(doc, "Combined samples", this.history),
        this.removeButton
      ]),
      this.stage
    ]);
    this.details = element(doc, "details", {
      className: "pair-signing",
      attributes: { id: "pair-signing" }
    }, [
      element(doc, "summary", { text: "Cross-page pair · 跨页对稿组合签样" }),
      body
    ]);
    this.root.append(this.details);
    this.populateChoices();
  }

  populateChoices() {
    const doc = this.document;
    const stories = [...this.desk.stories.values()];
    for (const select of [this.first, this.second]) {
      select.replaceChildren(...stories.map(story => option(doc, story.id, story.title)));
    }
    this.group.replaceChildren(
      ...pairGroups.map((group, index) => option(doc, "group:" + index, group.title)),
      option(doc, "custom", "Custom pair")
    );
    const presetIndex = pairGroups.findIndex(group =>
      group.stories.every(id => this.desk.stories.has(id)));
    if (presetIndex >= 0) {
      const preset = pairGroups[presetIndex];
      this.group.value = "group:" + presetIndex;
      this.first.value = preset.stories[0];
      this.second.value = preset.stories[1];
    } else {
      this.group.value = "custom";
      this.first.value = stories[0].id;
      this.second.value = stories[1]?.id ?? stories[0].id;
    }
  }

  onGroupChange() {
    if (this.group.value === "custom") return;
    const index = Number(this.group.value.slice("group:".length));
    const group = pairGroups[index];
    if (!group) return;
    this.first.value = group.stories[0];
    this.second.value = group.stories[1];
    this.render();
  }

  onChoiceChange(event) {
    if (this.first.value === this.second.value) {
      const changed = event.target;
      const replacement = this.storyIds().find(id => id !== changed.value) ?? changed.value;
      if (changed === this.first) this.second.value = replacement;
      else this.first.value = replacement;
    }
    this.group.value = "custom";
    this.render();
  }

  currentIds() {
    return [this.first.value, this.second.value];
  }

  start() {
    const ids = this.currentIds();
    const started = this.signing.begin(ids);
    if (!started.ok) {
      this.notify(started.reason, "error");
      this.render();
      return;
    }
    this.details.open = true;
    const combination = this.signing.active;
    if (combination?.state === CombinationState.invalid) {
      this.notify(combination.reason, "error");
    } else if (combination?.state === CombinationState.waiting ||
      combination?.state === CombinationState.ready) {
      this.notify("Combination started for " + ids.map(id => this.desk.get(id).title).join(" + ") +
        "; the pair is held until both current proofs are complete.");
    }
    // A synchronous or later auto-commit announces success through the
    // signing "signed" event handled in onSigningEvent.
    this.render();
  }

  cancel() {
    const result = this.signing.cancel();
    if (result.ok) this.notify("Waiting combination cancelled.");
    this.render();
  }

  removeView() {
    const key = Number(this.history.value);
    if (!key) return;
    this.shelf.removeCombined(key);
    if (this.viewKey === key) this.viewKey = null;
    this.renderedKey = null;
    this.notify("Removed combined sample #" + key + ".");
    this.refreshHistory();
    this.renderView();
  }

  onSigningEvent(event, combination) {
    if (event.type === "signed" && event.combined) {
      this.viewKey = event.combined.key;
      this.renderedKey = null;
      this.notify("Combined sign-off ready: " + event.combined.title + ".");
    } else if (event.type === "invalidated") {
      this.notify(combination.reason, "error");
    }
    this.render();
  }

  sameAsActive(ids) {
    const combo = this.signing.active;
    return Boolean(combo && combo.ids.length === ids.length &&
      combo.ids.every((id, index) => id === ids[index]));
  }

  render() {
    this.renderChoice();
    this.renderAction();
    this.refreshHistory();
    this.renderView();
  }

  renderChoice() {
    const ids = this.currentIds();
    ids.forEach((id, index) => {
      const row = this.rows[index];
      if (!id || !this.desk.stories.has(id)) return;
      const story = this.desk.get(id);
      const state = this.coordinator.get(id);
      const signed = this.shelf.findSigned(id, story.revision);
      row.title.textContent = story.title + " · revision " + story.revision;
      let ready = false;
      if (signed) {
        row.state.textContent = "Already signed at this revision — the combination reuses signed proof #" +
          signed.key + " and will not register it again.";
        ready = true;
      } else if (state?.phase === "complete" && state.edition?.revision === story.revision) {
        row.state.textContent = "Current full proof ready · " + state.edition.pages.length + " pages";
        ready = true;
      } else {
        row.state.textContent = liveMemberText(state, story);
      }
      row.state.classList.toggle("is-ready", ready);
      row.badge.hidden = !signed;
      row.badge.textContent = signed ? "reuse #" + signed.key : "";
    });
  }

  renderAction() {
    const ids = this.currentIds();
    const combo = this.sameAsActive(ids) ? this.signing.active : null;
    const state = combo?.state ?? null;
    this.cancelButton.disabled = !(state === CombinationState.waiting || state === CombinationState.ready);

    if (state === CombinationState.waiting || state === CombinationState.ready) {
      this.signButton.disabled = true;
      this.signButton.textContent = state === CombinationState.ready
        ? "Committing combined pair…"
        : "Waiting for both current proofs…";
      this.status.dataset.kind = "waiting";
      this.status.textContent = combo.reason ?? combo.members
        .map(member => (member.ready ? "✓ " : "… ") + this.desk.get(member.id).title + ": " + member.detail)
        .join("  ·  ");
      return;
    }
    if (state === CombinationState.invalid) {
      this.signButton.disabled = false;
      this.signButton.textContent = "Start a new combination";
      this.status.dataset.kind = "error";
      this.status.textContent = combo.reason;
      return;
    }
    if (state === CombinationState.signed) {
      this.signButton.disabled = false;
      this.signButton.textContent = "Sign this pair again";
      this.status.dataset.kind = "ok";
      this.status.textContent = "Combined sample #" + combo.combined.key +
        " holds both current editions (" + combo.combined.members.map(m =>
          m.title + " r" + m.revision + (m.reused ? " reused" : " signed")).join("; ") + ").";
      return;
    }
    if (state === CombinationState.cancelled) {
      this.signButton.disabled = false;
      this.signButton.textContent = "Sign combined pair";
      this.status.dataset.kind = "";
      this.status.textContent = combo.reason ?? "Combination cancelled.";
      return;
    }
    const ready = ids.every(id => {
      const story = this.desk.get(id);
      const state = this.coordinator.get(id);
      return Boolean(this.shelf.findSigned(id, story.revision) ||
        (state?.phase === "complete" && state.edition?.revision === story.revision));
    });
    this.signButton.disabled = false;
    this.signButton.textContent = "Sign combined pair";
    this.status.dataset.kind = ready ? "ok" : "";
    this.status.textContent = ready
      ? "Both current proofs are ready — one submission creates the paired sample."
      : "Start the combination; it waits for both manuscripts and commits atomically once complete.";
  }

  refreshHistory() {
    const doc = this.document;
    const combos = this.shelf.combinations;
    const previous = this.history.value;
    const currentKeys = [...this.history.options].map(item => item.value).join(",");
    const nextKeys = combos.map(combo => String(combo.key)).join(",");
    if (currentKeys !== nextKeys || this.history.options.length === 0) {
      this.history.replaceChildren(
        option(doc, "", "Latest combined sample"),
        ...combos.map(combo => option(doc, combo.key,
          "#" + combo.key + " · " + combo.title + " · " +
          combo.members.map(member => "r" + member.revision).join(" + ")))
      );
    }
    // Follow the combo the panel is viewing (a freshly signed sample sets
    // viewKey), then preserve a manually chosen previous selection, and only
    // then fall back to the newest combination.
    const viewed = this.viewKey && combos.some(combo => combo.key === this.viewKey)
      ? String(this.viewKey)
      : null;
    if (viewed) {
      this.history.value = viewed;
    } else if (combos.some(combo => String(combo.key) === previous)) {
      this.history.value = previous;
    } else if (combos.length) {
      this.history.value = String(combos[0].key);
      this.viewKey = combos[0].key;
    } else {
      this.history.value = "";
      this.viewKey = null;
      this.renderedKey = null;
    }
    this.removeButton.disabled = !this.history.value;
  }

  renderView() {
    const combined = (this.viewKey ? this.shelf.getCombined(this.viewKey) : null) ??
      this.shelf.combinations[0] ?? null;
    if (!combined) {
      this.renderedKey = null;
      this.panes = [];
      this.stage.replaceChildren(element(this.document, "p", {
        className: "muted small",
        text: "The signed pair will appear here with both manuscripts' full page editions."
      }));
      return;
    }
    if (this.renderedKey === combined.key) return;
    this.renderedKey = combined.key;
    this.buildPanes(combined);
  }

  buildPanes(combined) {
    const doc = this.document;
    this.stage.replaceChildren();
    this.panes = [];
    const grid = element(doc, "div", { className: "pair-sheets" });
    combined.members.forEach((member, index) => {
      const nav = this.navigators[index] ?? new ProofNavigator();
      this.navigators[index] = nav;
      nav.open(member.id, member.edition, member.key);
      const paneStage = element(doc, "div", {
        className: "pair-pane-stage",
        attributes: { "data-member": member.id, "data-revision": member.revision }
      });
      const previous = button(doc, "←", () => this.pageBy(index, -1), {
        attributes: { "aria-label": "Previous page of " + member.title }
      });
      const next = button(doc, "→", () => this.pageBy(index, 1), {
        attributes: { "aria-label": "Next page of " + member.title }
      });
      const label = element(doc, "span", {
        className: "small",
        attributes: { id: "pair-page-label-" + index }
      });
      const head = element(doc, "div", { className: "pair-pane-head" }, [
        element(doc, "span", { className: "pair-pane-role", text: index === 0 ? "甲" : "乙" }),
        element(doc, "strong", { text: member.title }),
        element(doc, "span", {
          className: "small muted",
          text: "r" + member.revision + " · " + member.pageCount + " pages · " +
            (member.reused ? "reused signed #" + member.key : "newly signed #" + member.key)
        })
      ]);
      const pane = element(doc, "article", { className: "pair-pane" }, [
        head,
        paneStage,
        element(doc, "div", { className: "page-controls" }, [previous, label, next])
      ]);
      grid.append(pane);
      this.panes.push({ nav, stage: paneStage, label, previous, next });
      this.paintPane(index);
    });
    this.stage.append(
      element(doc, "p", {
        className: "small muted pair-combined-caption",
        text: "Combined sign-off #" + combined.key + " · " + combined.title +
          " · submitted " + new Date(combined.at).toLocaleString()
      }),
      grid
    );
  }

  pageBy(index, by) {
    const pane = this.panes[index];
    if (!pane) return;
    pane.nav.move(by);
    this.paintPane(index);
  }

  paintPane(index) {
    const pane = this.panes[index];
    if (!pane) return;
    const page = pane.nav.page;
    pane.previous.disabled = !page || pane.nav.number <= 1;
    pane.next.disabled = !page || pane.nav.number >= pane.nav.count;
    pane.label.textContent = page
      ? "Page " + pane.nav.number + " of " + pane.nav.count
      : "Waiting for layout";
    pane.stage.replaceChildren(page
      ? paintPage(this.document, page)
      : element(this.document, "p", { className: "muted", text: "No page to show yet" }));
  }

  close() {
    this.stopSigning();
    this.stopDesk();
    this.stopPreview();
    this.signing.close();
  }
}
