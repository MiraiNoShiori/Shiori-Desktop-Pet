/**
 * AIRI-inspired ultra-clean minimal porcelain speech bubble with brisk typewriter reveal.
 * Zero backdrop-filter so Windows DWM transparent composition remains 60FPS butter-smooth.
 */
export class SpeechBubble {
  readonly element: HTMLDivElement;
  private hideTimer?: number;
  private typeTimer?: number;

  constructor(parent: HTMLElement) {
    this.element = document.createElement("div");
    this.element.className = "speech-bubble";
    this.element.setAttribute("role", "status");
    this.element.setAttribute("aria-live", "polite");
    parent.appendChild(this.element);
  }

  show(tag: string, text: string, durationMs = 3200): void {
    if (this.hideTimer !== undefined) {
      window.clearTimeout(this.hideTimer);
    }
    if (this.typeTimer !== undefined) {
      window.clearInterval(this.typeTimer);
      this.typeTimer = undefined;
    }

    this.element.replaceChildren();
    if (tag) {
      const badge = document.createElement("span");
      badge.className = "speech-bubble-tag";
      badge.textContent = tag;
      this.element.appendChild(badge);
    }

    const textNode = document.createTextNode("");
    this.element.appendChild(textNode);
    this.element.classList.add("is-visible");

    const chars = Array.from(text);
    const startMs = performance.now();
    const totalRevealMs = Math.min(260, Math.max(90, chars.length * 10));
    textNode.textContent = chars.slice(0, Math.min(chars.length, 4)).join("");
    if (chars.length > 4) {
      this.typeTimer = window.setInterval(() => {
        const ratio = Math.min(1, (performance.now() - startMs) / totalRevealMs);
        const idx = Math.max(4, Math.ceil(chars.length * ratio));
        textNode.textContent = chars.slice(0, idx).join("");
        if (idx >= chars.length && this.typeTimer !== undefined) {
          window.clearInterval(this.typeTimer);
          this.typeTimer = undefined;
        }
      }, 24);
    }

    this.hideTimer = window.setTimeout(() => {
      this.element.classList.remove("is-visible");
      this.hideTimer = undefined;
    }, durationMs);
  }

  hide(): void {
    if (this.hideTimer !== undefined) {
      window.clearTimeout(this.hideTimer);
      this.hideTimer = undefined;
    }
    if (this.typeTimer !== undefined) {
      window.clearInterval(this.typeTimer);
      this.typeTimer = undefined;
    }
    this.element.classList.remove("is-visible");
  }
}
