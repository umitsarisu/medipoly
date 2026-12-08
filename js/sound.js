let soundEnabled = localStorage.getItem("medipoly_sound") !== "off";
let audioCtx = null;

export function isSoundEnabled() {
  return soundEnabled;
}

export function toggleSound() {
  soundEnabled = !soundEnabled;
  localStorage.setItem("medipoly_sound", soundEnabled ? "on" : "off");
  if (soundEnabled) playSfx("coin");
  return soundEnabled;
}

function getCtx() {
  if (!audioCtx) {
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  }
  if (audioCtx.state === "suspended") {
    audioCtx.resume();
  }
  return audioCtx;
}

function playTone(ctx, freq, start, dur, wave = "triangle", vol = 0.38, slideTo = null) {
  const now = ctx.currentTime;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = wave;
  osc.frequency.setValueAtTime(freq, now + start);
  if (slideTo) {
    osc.frequency.exponentialRampToValueAtTime(slideTo, now + start + dur);
  }
  gain.gain.setValueAtTime(vol, now + start);
  gain.gain.exponentialRampToValueAtTime(0.001, now + start + dur);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(now + start);
  osc.stop(now + start + dur);
}

export function playSfx(type) {
  if (!soundEnabled) return;
  try {
    const ctx = getCtx();

    if (type === "dice") {
      // Gerçekçi çoklu zar sekmesi
      const delays = [0, 0.055, 0.11, 0.17, 0.24, 0.32];
      delays.forEach((d, i) => {
        const baseFreq = 190 + ((i * 73) % 140);
        playTone(ctx, baseFreq, d, 0.048, "square", 0.30, baseFreq * 0.7);
      });
    } else if (type === "step") {
      // Piyon ahşap dokunuşu
      playTone(ctx, 540, 0, 0.05, "triangle", 0.25, 320);
    } else if (type === "coin") {
      // Kasa & para tahsilat akoru
      playTone(ctx, 987.77, 0, 0.09, "triangle", 0.42);
      playTone(ctx, 1318.51, 0.08, 0.24, "triangle", 0.45);
    } else if (type === "pay") {
      // Ödeme / düşüş sesi
      playTone(ctx, 390, 0, 0.11, "sawtooth", 0.30, 310);
      playTone(ctx, 260, 0.11, 0.22, "sawtooth", 0.32, 185);
    } else if (type === "build") {
      // İnşaat çekiç ritmi
      playTone(ctx, 320, 0, 0.07, "square", 0.32, 220);
      playTone(ctx, 440, 0.09, 0.07, "square", 0.34, 300);
      playTone(ctx, 587.33, 0.18, 0.15, "triangle", 0.40);
    } else if (type === "alert") {
      // Kart & açık artırma bildirimi
      playTone(ctx, 523.25, 0, 0.11, "sine", 0.38);
      playTone(ctx, 659.25, 0.11, 0.16, "sine", 0.40);
    } else if (type === "jail") {
      // Kodes alarmı
      playTone(ctx, 440, 0, 0.16, "sawtooth", 0.32, 330);
      playTone(ctx, 330, 0.17, 0.24, "sawtooth", 0.32, 220);
    } else if (type === "tick") {
      // Açık artırma son saniye tik-tak
      playTone(ctx, 880, 0, 0.04, "sine", 0.22);
    } else if (type === "win") {
      // Oyun sonu zafer fanfarı
      playTone(ctx, 523.25, 0, 0.14, "triangle", 0.45);
      playTone(ctx, 659.25, 0.14, 0.14, "triangle", 0.45);
      playTone(ctx, 783.99, 0.28, 0.14, "triangle", 0.45);
      playTone(ctx, 1046.50, 0.42, 0.45, "triangle", 0.50);
    }
  } catch (_) {}
}
