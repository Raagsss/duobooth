let audioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return null;
  if (!audioCtx) {
    audioCtx = new Ctx();
  }
  if (audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

export function playTone(
  frequency: number,
  duration = 0.06,
  type: OscillatorType = 'sine',
  volume = 0.07
): void {
  try {
    const ctx = getAudioContext();
    if (!ctx) return;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(frequency, ctx.currentTime);
    gain.gain.setValueAtTime(volume, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.0008, ctx.currentTime + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + duration);
  } catch {
    // Ignore autoplay or restricted audio environments
  }
}

export function playCountdownTick(secondsLeft: number, muted: boolean): void {
  if (muted) return;
  const freq = secondsLeft === 1 ? 760 : 560;
  playTone(freq, 0.055, 'sine', 0.07);
}

export function playShutterSound(muted: boolean): void {
  if (muted) return;
  // Crisp dual-stage mechanical shutter click
  playTone(940, 0.035, 'triangle', 0.12);
  window.setTimeout(() => {
    playTone(460, 0.075, 'sine', 0.09);
  }, 32);
}
