import { LitElement, html, nothing } from "lit";
import { property, state } from "lit/decorators.js";
import { t } from "../../i18n/index.ts";
import "../../styles/option-card.css";

type OptionCardOption = {
  value: string;
  label: string;
  description?: string;
  recommended?: boolean;
};

type OptionCardProps = {
  header?: string;
  question: string;
  options: readonly OptionCardOption[];
  disabled?: boolean;
  onSelect?: (value: string) => void;
  onSkip?: () => void;
};

/**
 * QW-4 (2026-12-31, arXiv:2612.49042): neutral deterministic option order.
 * Option lists arrive agent/custodian-composed, and favorite-first placement
 * plus "recommended" marks measurably bias user choice (21,289-question
 * study). Render options in a stable code-point order by value (label as
 * tiebreak) so neither position nor the defensive top-4 truncation is
 * composer-controlled; the recommended badge still marks the composer's
 * preference explicitly, but nothing is preselected or auto-focused.
 */
function neutralOptionOrder(options: readonly OptionCardOption[]): OptionCardOption[] {
  return [...options].sort((a, b) => {
    if (a.value !== b.value) {
      return a.value < b.value ? -1 : 1;
    }
    return a.label < b.label ? -1 : a.label > b.label ? 1 : 0;
  });
}

class OptionCard extends LitElement {
  override createRenderRoot() {
    return this;
  }

  @property({ attribute: false }) props?: OptionCardProps;
  @state() private selectedValue = "";
  private requestKey = "";

  override willUpdate(): void {
    const props = this.props;
    const requestKey = props
      ? JSON.stringify([
          props.header ?? "",
          props.question,
          neutralOptionOrder(props.options).map((option) => [
            option.value,
            option.label,
            option.recommended === true,
          ]),
        ])
      : "";
    if (requestKey === this.requestKey) {
      return;
    }
    this.requestKey = requestKey;
    // QW-4 (arXiv:2612.49042): no selection priming — nothing arrives
    // pre-checked or focused when a new question renders. The recommended
    // badge still marks the composer's preference explicitly; the user
    // actively selects.
    this.selectedValue = "";
  }

  private select(value: string): void {
    if (this.props?.disabled) {
      return;
    }
    this.selectedValue = value;
    this.props?.onSelect?.(value);
    this.dispatchEvent(
      new CustomEvent<{ value: string }>("option-select", {
        bubbles: true,
        composed: true,
        detail: { value },
      }),
    );
  }

  private skip(): void {
    if (this.props?.disabled) {
      return;
    }
    this.props?.onSkip?.();
    this.dispatchEvent(new CustomEvent("option-skip", { bubbles: true, composed: true }));
  }

  override render() {
    const props = this.props;
    if (!props) {
      return nothing;
    }
    // QW-4 (arXiv:2612.49042): neutral deterministic order before the
    // defensive top-4 cap — neither ordering nor truncation is
    // composer-controlled.
    const options = neutralOptionOrder(props.options).slice(0, 4);
    const recommendedIndex = options.findIndex((option) => option.recommended === true);
    return html`
      <section class="option-card" role="group" aria-label=${props.question}>
        ${props.header ? html`<div class="option-card__chip">${props.header}</div>` : nothing}
        <div class="option-card__question">${props.question}</div>
        <div class="option-card__choices" role="radiogroup">
          ${options.map((option, index) => {
            const recommended = index === recommendedIndex;
            const selected = option.value === this.selectedValue;
            return html`
              <button
                class=${`option-card__choice ${
                  recommended ? "option-card__choice--recommended" : ""
                } ${selected ? "option-card__choice--selected" : ""}`}
                type="button"
                role="radio"
                aria-checked=${selected ? "true" : "false"}
                data-option-value=${option.value}
                ?disabled=${props.disabled}
                @click=${() => this.select(option.value)}
              >
                <span class="option-card__choice-copy">
                  <strong>${option.label}</strong>
                  ${
                    option.description
                      ? html`<span class="option-card__description">${option.description}</span>`
                      : nothing
                  }
                </span>
                ${
                  recommended
                    ? html`<span class="option-card__recommended">
                        ${t("optionCard.recommended")}
                      </span>`
                    : nothing
                }
              </button>
            `;
          })}
        </div>
        <button
          class="option-card__skip"
          type="button"
          ?disabled=${props.disabled}
          @click=${() => this.skip()}
        >
          ${t("optionCard.skip")}
        </button>
      </section>
    `;
  }
}

if (!customElements.get("openclaw-option-card")) {
  customElements.define("openclaw-option-card", OptionCard);
}

declare global {
  interface HTMLElementTagNameMap {
    "openclaw-option-card": OptionCard;
  }
}
