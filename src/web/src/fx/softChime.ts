/**
 * Pure WebAudio gentle porcelain chime synthesizer (zero external audio files).
 * Respects user mute toggle and silently ignores autoplay restrictions before first interaction.
 */
export class SoftChime {
  private ctx: AudioContext | null = null;
  private enabled = true;

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  private ensureContext(): AudioContext | null {
    if (!this.enabled) return null;
    if (typeof window === "undefined") return null;
    try {
      if (!this.ctx) {
        const Ctor =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!Ctor) return null;
        this.ctx = new Ctor();
      }
      if (this.ctx.state === "suspended") {
        void this.ctx.resume().catch(() => {});
      }
      return this.ctx;
    } catch {
      return null;
    }
  }

  private playTone(
    ctx: AudioContext,
    freq: number,
    startOffset: number,
    duration: number,
    gainPeak: number,
    type: OscillatorType = "sine",
  ): void {
    const now = ctx.currentTime + startOffset;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(gainPeak, now + 0.018);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  /** Warm ascending sakura-bell triad for Antigravity task completion */
  playTaskDone(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    this.playTone(ctx, 523.25, 0.0, 0.28, 0.075, "triangle"); // C5
    this.playTone(ctx, 659.25, 0.09, 0.30, 0.08, "sine"); // E5
    this.playTone(ctx, 783.99, 0.18, 0.42, 0.085, "sine"); // G5
  }

  /** Soft amber two-note alert for tool error / interruption */
  playTaskError(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    this.playTone(ctx, 440.0, 0.0, 0.22, 0.065, "triangle"); // A4
    this.playTone(ctx, 349.23, 0.14, 0.32, 0.065, "triangle"); // F4
  }

  /** Subtle single bell for break / context reminder */
  playGentlePing(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    this.playTone(ctx, 698.46, 0.0, 0.34, 0.055, "sine"); // F5
  }
}
