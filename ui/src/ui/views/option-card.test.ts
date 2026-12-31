/* @vitest-environment jsdom */

import { html, render } from "lit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "./option-card.ts";

describe("option card", () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.append(container);
  });

  afterEach(() => {
    container.remove();
  });

  it("orders options neutrally, labels the recommendation without preselecting it (QW-4)", async () => {
    const onSelect = vi.fn();
    const selected = vi.fn();
    container.addEventListener("option-select", selected);
    render(
      html`<openclaw-option-card
        .props=${{
          header: "Access",
          question: "How should OpenClaw help?",
          options: [
            { value: "guarded", label: "Ask first" },
            {
              value: "full",
              label: "Full access",
              description: "Use announced defaults",
              recommended: true,
            },
          ],
          onSelect,
        }}
      ></openclaw-option-card>`,
      container,
    );
    const card = container.querySelector("openclaw-option-card")!;
    await card.updateComplete;
    const buttons = [...container.querySelectorAll<HTMLButtonElement>(".option-card__choice")];

    // QW-4 (arXiv:2612.49042): stable code-point order by value — the
    // composer cannot favorite by placement ("full" < "guarded").
    expect(buttons.map((b) => b.dataset.optionValue)).toEqual(["full", "guarded"]);
    // The recommendation is still labeled, but nothing arrives pre-checked
    // or focused — the user actively selects.
    const recommended = buttons[0]!;
    expect(recommended.textContent).toContain("Recommended");
    expect(recommended.getAttribute("aria-checked")).toBe("false");
    expect(document.activeElement).not.toBe(recommended);
    recommended.click();

    expect(onSelect).toHaveBeenCalledWith("full");
    expect(selected).toHaveBeenCalledOnce();
    const selectEvent = selected.mock.calls[0]![0] as CustomEvent;
    expect(selectEvent.detail).toEqual({ value: "full" });
  });

  it("truncates to 4 by the neutral order, not composer order (QW-4)", async () => {
    render(
      html`<openclaw-option-card
        .props=${{
          question: "Pick one",
          options: [
            { value: "zeta", label: "Z", recommended: true },
            { value: "alpha", label: "A" },
            { value: "bravo", label: "B" },
            { value: "charlie", label: "C" },
            { value: "delta", label: "D" },
          ],
        }}
      ></openclaw-option-card>`,
      container,
    );
    await container.querySelector("openclaw-option-card")!.updateComplete;
    const buttons = [...container.querySelectorAll<HTMLButtonElement>(".option-card__choice")];
    // The defensive top-4 cap follows the neutral order: a composer cannot
    // buy a slot by placement.
    expect(buttons.map((b) => b.dataset.optionValue)).toEqual([
      "alpha",
      "bravo",
      "charlie",
      "delta",
    ]);
  });

  it("always renders a skip affordance and emits dismissal", async () => {
    const onSkip = vi.fn();
    const skipped = vi.fn();
    container.addEventListener("option-skip", skipped);
    render(
      html`<openclaw-option-card
        .props=${{
          question: "Choose one",
          options: [
            { value: "one", label: "One" },
            { value: "two", label: "Two" },
          ],
          onSkip,
        }}
      ></openclaw-option-card>`,
      container,
    );
    await container.querySelector("openclaw-option-card")!.updateComplete;
    container.querySelector<HTMLButtonElement>(".option-card__skip")!.click();

    expect(onSkip).toHaveBeenCalledOnce();
    expect(skipped).toHaveBeenCalledOnce();
  });
});
