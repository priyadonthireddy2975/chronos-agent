const bars = 26;

export function createWave(canvas) {
  const levels = new Array(bars).fill(0);
  const ctx = canvas.getContext?.("2d") ?? null;

  function draw() {
    if (!ctx) return;
    const { width, height } = canvas;
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = getComputedStyle(canvas).color || "#888";
    const slot = width / bars;
    for (let i = 0; i < bars; i++) {
      const h = Math.max(2, levels[i] * height);
      ctx.fillRect(i * slot + slot * 0.2, (height - h) / 2, slot * 0.6, h);
    }
  }

  return {
    push(level) {
      levels.push(Math.max(0, Math.min(1, level)));
      levels.shift();
      draw();
    },
    clear() {
      levels.fill(0);
      draw();
    },
    get levels() {
      return levels.slice();
    },
  };
}

export async function startMeter(win, onLevel) {
  const media = win.navigator?.mediaDevices;
  const Context = win.AudioContext || win.webkitAudioContext;
  if (!media?.getUserMedia || !Context) return () => {};
  let stream;
  try {
    stream = await media.getUserMedia({ audio: true });
  } catch {
    return () => {};
  }
  const context = new Context();
  const analyser = context.createAnalyser();
  analyser.fftSize = 512;
  context.createMediaStreamSource(stream).connect(analyser);
  const data = new Float32Array(analyser.fftSize);
  const timer = setInterval(() => {
    analyser.getFloatTimeDomainData(data);
    let sum = 0;
    for (let i = 0; i < data.length; i++) sum += data[i] * data[i];
    onLevel(Math.min(1, Math.sqrt(sum / data.length) * 6));
  }, 60);
  return () => {
    clearInterval(timer);
    stream.getTracks().forEach((track) => track.stop());
    context.close?.();
  };
}
