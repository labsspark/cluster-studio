const promptForm = document.getElementById("prompt-box");
const promptInput = document.getElementById("prompt-input");
const promptStatus = document.getElementById("prompt-status");

const ENGINE_PALETTES = {
  AUTO: { r: 148, g: 163, b: 184, r2: 99, g2: 102, b2: 241, darkR: 12, darkG: 16, darkB: 28 },
  AURA: { r: 0, g: 217, b: 255, r2: 14, g2: 140, b2: 255, darkR: 3, darkG: 16, darkB: 40 },
  PRISM: { r: 168, g: 85, b: 247, r2: 109, g2: 40, b2: 217, darkR: 16, darkG: 6, darkB: 34 },
};

const RED_WAVE_COLOR = { r: 255, g: 38, b: 72, r2: 190, g2: 18, b2: 60 };

const EFFORT_TIERS = [
  { id: "low", label: "Low", norm: 0 },
  { id: "medium", label: "Medium", norm: 1 / 3 },
  { id: "high", label: "High", norm: 2 / 3 },
  { id: "breakthrough", label: "Breakthrough", norm: 1 },
];

function lerp(start, end, amt) {
  return start + (end - start) * amt;
}

function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

function getNearestTier(norm) {
  let closest = EFFORT_TIERS[0];
  let minDist = Infinity;
  for (const tier of EFFORT_TIERS) {
    const dist = Math.abs(norm - tier.norm);
    if (dist < minDist) {
      minDist = dist;
      closest = tier;
    }
  }
  return closest;
}

function getTierById(id) {
  return EFFORT_TIERS.find((t) => t.id === id) || EFFORT_TIERS[1];
}

function getTargetParticleCount(norm) {
  // Low (0): 0 particles
  // Medium (0.333): 8 particles
  // High (0.667): +40% -> 11 particles
  // Breakthrough (1.0): 26 flowing particles
  if (norm <= 0.14) return 0;
  if (norm <= 1 / 3) {
    const t = (norm - 0.14) / (1 / 3 - 0.14);
    return Math.round(lerp(0, 8, t));
  }
  if (norm <= 2 / 3) {
    const t = (norm - 1 / 3) / (1 / 3);
    return Math.round(lerp(8, 11.2, t));
  }
  const t = (norm - 2 / 3) / (1 / 3);
  return Math.round(lerp(11.2, 26, t));
}

class ClusterModelSelector {
  constructor({ model = "AUTO", effort = "medium", onModelChange, onEffortChange }) {
    this.model = model;
    this.effort = effort;
    this.targetNorm = getTierById(effort).norm;
    this.visualNorm = this.targetNorm;
    this.springVelocity = 0;

    this.onModelChange = onModelChange;
    this.onEffortChange = onEffortChange;

    this.picker = document.getElementById("model-picker");
    this.toggleBtn = document.getElementById("agent-toggle");
    this.modelLabel = document.getElementById("selected-model-label");
    this.pillTag = document.getElementById("pill-tag");

    this.drawer = document.getElementById("model-drawer");
    this.modelOptions = document.querySelectorAll(".model-option");

    this.bubble = document.getElementById("reasoning-bubble");
    this.statusText = document.getElementById("effort-status-text");
    this.bubbleModelName = document.getElementById("bubble-model-name");
    this.backBtn = document.getElementById("bubble-back-btn");

    this.trackShell = document.getElementById("effort-track-shell");
    this.thumbEl = document.getElementById("effort-thumb");
    this.dots = document.querySelectorAll(".effort-dot");
    this.canvas = document.getElementById("effort-canvas");
    this.ctx = this.canvas.getContext("2d");

    this.trackWidth = 310;
    this.trackHeight = 28;
    this.isDragging = false;
    this.thumbSX = 1;
    this.thumbSY = 1;
    this.targetRubber = 0;
    this.visualRubber = 0;
    this.dragRed = 0;
    this.lastRenderedTierId = null;
    this.lastThumbX = -1;
    this.lastRubberX = -999;
    this.lastThumbSX = -1;
    this.lastThumbSY = -1;
    this.lastRedClass = false;
    this.lastDotMask = "";
    this.breakthroughArmed = this.targetNorm < 0.82;
    this.redWaveActive = false;
    this.redWaveStart = 0;
    this.redWaveDuration = 1.45; // seconds
    this.nextRedWaveAt = Infinity;

    this.targetPalette = { ...ENGINE_PALETTES.AURA };
    this.currentPalette = { ...ENGINE_PALETTES.AURA };
    this.particles = Array.from({ length: 30 }, (_, i) => this.createParticle(i));

    this.lastTs = 0;
    this.time = 0;

    this.resizeCanvas();
    this.bindEvents();
    this.renderMeta(this.visualNorm);
    this.renderPill();

    window.addEventListener("resize", () => this.resizeCanvas());
    requestAnimationFrame((ts) => this.frame(ts));
  }

  createParticle(index) {
    return {
      xNorm: (index / 30 + Math.random() * 0.08) % 1,
      yNorm: 0.2 + Math.random() * 0.6,
      speed: 0.1 + Math.random() * 0.2,
      size: 1.35 + Math.random() * 1.15,
      phase: Math.random() * Math.PI * 2,
      twinkleSpeed: 1.6 + Math.random() * 2.2,
      driftAmp: 1.4 + Math.random() * 2.2,
    };
  }

  resizeCanvas() {
    // Use clientWidth/clientHeight so CSS scale(0.95) open animations never distort dimensions
    const w = this.trackShell.clientWidth;
    const h = this.trackShell.clientHeight;
    if (w > 0 && h > 0) {
      this.trackWidth = w;
      this.trackHeight = h;
    }
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.round(this.trackWidth * dpr);
    this.canvas.height = Math.round(this.trackHeight * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  getRawNormFromClientX(clientX) {
    const rect = this.trackShell.getBoundingClientRect();
    const scaleX = rect.width / Math.max(1, this.trackWidth);
    const pad = 14 * scaleX;
    const usable = Math.max(1, rect.width - pad * 2);
    return (clientX - rect.left - pad) / usable;
  }

  triggerBreakthroughWave() {
    this.redWaveActive = true;
    this.redWaveStart = this.time;
    this.nextRedWaveAt = Infinity;
    this.lastRedClass = true;
    this.trackShell.classList.add("is-red-wave");
  }

  stopBreakthroughLoop() {
    this.nextRedWaveAt = Infinity;
    this.redWaveActive = false;
    this.lastRedClass = false;
    this.trackShell.classList.remove("is-red-wave");
  }

  bindEvents() {
    this.toggleBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      const isAnyOpen =
        this.drawer.classList.contains("open") || this.bubble.classList.contains("open");

      if (isAnyOpen) {
        this.closeAll();
      } else if (this.model === "AUTO") {
        this.setDrawerOpen(true);
      } else {
        this.setBubbleOpen(true);
      }
    });

    this.modelOptions.forEach((option) => {
      option.addEventListener("click", () => {
        const chosen = option.dataset.model;
        this.setModel(chosen);
        this.setDrawerOpen(false);
        if (chosen !== "AUTO") {
          this.setBubbleOpen(true);
        }
      });
    });

    this.trackShell.addEventListener("pointerdown", (event) => {
      event.preventDefault();
      this.isDragging = true;
      this.springVelocity = 0;
      this.trackShell.classList.add("dragging");
      this.trackShell.setPointerCapture(event.pointerId);
      this.handlePointerMove(event.clientX);
    });

    this.trackShell.addEventListener("pointermove", (event) => {
      if (!this.isDragging) return;
      this.handlePointerMove(event.clientX);
    });

    const finishDrag = (event) => {
      if (!this.isDragging) return;
      this.isDragging = false;
      this.targetRubber = 0;
      this.trackShell.classList.remove("dragging");
      if (event.pointerId !== undefined && this.trackShell.hasPointerCapture(event.pointerId)) {
        this.trackShell.releasePointerCapture(event.pointerId);
      }
      const tier = getNearestTier(this.targetNorm);
      this.targetNorm = tier.norm;
      this.setEffortId(tier.id);
      if (tier.id === "breakthrough") {
        if (this.breakthroughArmed) {
          this.breakthroughArmed = false;
          this.triggerBreakthroughWave();
        }
      } else {
        this.breakthroughArmed = true;
        this.stopBreakthroughLoop();
      }
    };

    this.trackShell.addEventListener("pointerup", finishDrag);
    this.trackShell.addEventListener("pointercancel", finishDrag);

    // Keyboard arrow support
    this.trackShell.addEventListener("keydown", (event) => {
      const idx = EFFORT_TIERS.findIndex((t) => t.id === this.effort);
      if (event.key === "ArrowRight" || event.key === "ArrowUp") {
        event.preventDefault();
        const next = EFFORT_TIERS[Math.min(EFFORT_TIERS.length - 1, idx + 1)];
        this.snapToTier(next);
      } else if (event.key === "ArrowLeft" || event.key === "ArrowDown") {
        event.preventDefault();
        const prev = EFFORT_TIERS[Math.max(0, idx - 1)];
        this.snapToTier(prev);
      }
    });

    this.backBtn.addEventListener("click", () => {
      this.setBubbleOpen(false);
      this.setDrawerOpen(true);
    });

    document.addEventListener("click", (event) => {
      if (!this.picker.contains(event.target)) {
        this.closeAll();
      }
    });

    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        this.closeAll();
      }
    });
  }

  snapToTier(tier) {
    this.targetNorm = tier.norm;
    this.setEffortId(tier.id);
    if (tier.id === "breakthrough" && this.breakthroughArmed) {
      this.breakthroughArmed = false;
      this.triggerBreakthroughWave();
    } else if (tier.norm < 0.8) {
      this.breakthroughArmed = true;
      this.stopBreakthroughLoop();
    }
  }

  handlePointerMove(clientX) {
    const rawNorm = this.getRawNormFromClientX(clientX);
    const highStop = 2 / 3;

    // Require noticeably more sliding effort when pushing from High -> Breakthrough
    let norm;
    if (rawNorm <= highStop) {
      norm = clamp(rawNorm, 0, highStop);
    } else {
      const overHigh = clamp((rawNorm - highStop) / (1 - highStop), 0, 1.35);
      const resisted = clamp(Math.pow(overHigh, 1.75), 0, 1);
      norm = highStop + (1 - highStop) * resisted;
    }

    this.targetNorm = norm;

    // Apple rubber-band edge stretch + extra resistance tension past High
    if (rawNorm < 0) {
      this.targetRubber = -Math.min(1, Math.abs(rawNorm) * 1.4);
    } else if (rawNorm > 1) {
      this.targetRubber = Math.min(1, (rawNorm - 1) * 1.4);
    } else if (rawNorm > highStop) {
      this.targetRubber = ((rawNorm - highStop) / (1 - highStop)) * 0.32;
    } else {
      this.targetRubber = 0;
    }

    if (norm < 0.72) {
      this.breakthroughArmed = true;
      this.stopBreakthroughLoop();
    } else if (norm >= 0.94 && this.breakthroughArmed) {
      this.breakthroughArmed = false;
      this.triggerBreakthroughWave();
    }

    const tier = getNearestTier(norm);
    this.setEffortId(tier.id);
  }

  setEffortId(nextEffortId) {
    if (nextEffortId !== this.effort) {
      this.effort = nextEffortId;
      this.onEffortChange?.(this.effort);
      this.renderPill();
    }
  }

  setModel(nextModel) {
    this.model = nextModel;
    const engineKey = nextModel === "AUTO" ? "AURA" : nextModel;
    this.targetPalette = { ...(ENGINE_PALETTES[engineKey] || ENGINE_PALETTES.AURA) };
    this.onModelChange?.(this.model);
    this.renderPill();
  }

  renderMeta(norm) {
    const tier = getNearestTier(norm);
    const dotMask = EFFORT_TIERS.map(
      (t) => `${norm >= t.norm - 0.03 ? 1 : 0}${tier.id === t.id ? 1 : 0}`
    ).join("");

    if (tier.id !== this.lastRenderedTierId) {
      this.lastRenderedTierId = tier.id;
      this.statusText.textContent = tier.label;
      this.statusText.classList.toggle("is-breakthrough", tier.id === "breakthrough");
      this.trackShell.setAttribute("aria-valuetext", tier.label);
      this.trackShell.setAttribute("aria-valuenow", String(Math.round(norm * 100)));
    }

    if (dotMask !== this.lastDotMask) {
      this.lastDotMask = dotMask;
      this.trackShell.style.setProperty("--effort-norm", norm.toFixed(3));
      this.dots.forEach((dot, idx) => {
        const dotNorm = EFFORT_TIERS[idx].norm;
        dot.classList.toggle("passed", norm >= dotNorm - 0.03);
        dot.classList.toggle("active", tier.id === EFFORT_TIERS[idx].id);
      });
    }
  }

  renderPill() {
    this.picker.setAttribute("data-engine", this.model);
    this.bubbleModelName.textContent = this.model === "AUTO" ? "AURA" : this.model;

    if (this.model === "AUTO") {
      this.modelLabel.textContent = "AUTO";
      this.pillTag.textContent = "NEW";
      this.toggleBtn.classList.remove("active");
    } else {
      const tier = getTierById(this.effort);
      this.modelLabel.textContent = this.model;
      this.pillTag.textContent = tier.label.toUpperCase();
      this.toggleBtn.classList.add("active");
    }

    this.modelOptions.forEach((opt) => {
      opt.classList.toggle("selected", opt.dataset.model === this.model);
    });
  }

  setDrawerOpen(isOpen) {
    this.drawer.classList.toggle("open", isOpen);
    this.drawer.setAttribute("aria-hidden", String(!isOpen));
    this.toggleBtn.setAttribute(
      "aria-expanded",
      String(isOpen || this.bubble.classList.contains("open"))
    );
  }

  setBubbleOpen(isOpen) {
    this.bubble.classList.toggle("open", isOpen);
    this.bubble.setAttribute("aria-hidden", String(!isOpen));
    this.toggleBtn.setAttribute(
      "aria-expanded",
      String(isOpen || this.drawer.classList.contains("open"))
    );
    if (isOpen) {
      this.resizeCanvas();
    }
  }

  closeAll() {
    this.setDrawerOpen(false);
    this.setBubbleOpen(false);
  }

  frame(timestamp) {
    const dt = Math.min(0.05, (timestamp - (this.lastTs || timestamp)) * 0.001);
    this.lastTs = timestamp;
    this.time = timestamp * 0.001;

    // Smooth startup & elastic spring settle when reaching target stop
    if (this.isDragging) {
      const followRate = 1 - Math.exp(-36 * dt);
      const prevNorm = this.visualNorm;
      this.visualNorm = lerp(this.visualNorm, this.targetNorm, followRate);
      this.springVelocity = (this.visualNorm - prevNorm) / Math.max(0.001, dt);
    } else {
      const stiffness = 310;
      const damping = 19;
      const force = (this.targetNorm - this.visualNorm) * stiffness;
      this.springVelocity = (this.springVelocity + force * dt) * Math.exp(-damping * dt);
      this.visualNorm = clamp(this.visualNorm + this.springVelocity * dt, 0, 1);
      if (Math.abs(this.targetNorm - this.visualNorm) < 0.0004 && Math.abs(this.springVelocity) < 0.0015) {
        this.visualNorm = this.targetNorm;
        this.springVelocity = 0;
      }
    }

    // Dynamic Island stretchy squash-and-stretch + rubber-band edge pull
    const uiFollow = 1 - Math.exp(-22 * dt);
    this.visualRubber = lerp(this.visualRubber, this.targetRubber, uiFollow);

    const velStretch = Math.min(0.22, Math.abs(this.springVelocity) * 0.06);
    const baseScale = this.isDragging ? 1.09 : 1;
    const targetSX = baseScale + velStretch + Math.abs(this.visualRubber) * 0.08;
    const targetSY = baseScale - velStretch * 0.45 - Math.abs(this.visualRubber) * 0.04;
    this.thumbSX = lerp(this.thumbSX, targetSX, uiFollow);
    this.thumbSY = lerp(this.thumbSY, targetSY, uiFollow);

    const rubberX = Math.round(this.visualRubber * 600) / 100;
    if (Math.abs(rubberX - this.lastRubberX) > 0.01) {
      this.lastRubberX = rubberX;
      this.trackShell.style.setProperty("--rubber-x", `${rubberX}px`);
    }

    const roundedSX = Math.round(this.thumbSX * 1000) / 1000;
    const roundedSY = Math.round(this.thumbSY * 1000) / 1000;
    if (Math.abs(roundedSX - this.lastThumbSX) > 0.001 || Math.abs(roundedSY - this.lastThumbSY) > 0.001) {
      this.lastThumbSX = roundedSX;
      this.lastThumbSY = roundedSY;
      this.thumbEl.style.setProperty("--thumb-sx", String(roundedSX));
      this.thumbEl.style.setProperty("--thumb-sy", String(roundedSY));
    }

    // Smooth palette interpolation (dt-independent)
    const paletteFollow = 1 - Math.exp(-10 * dt);
    for (const key of ["r", "g", "b", "r2", "g2", "b2", "darkR", "darkG", "darkB"]) {
      this.currentPalette[key] = lerp(this.currentPalette[key], this.targetPalette[key], paletteFollow);
    }

    // Update particles
    const e = this.visualNorm;
    const breakthroughFactor = Math.max(0, (e - 0.72) / 0.28);
    const speedMult = 0.28 + e * 1.15 + breakthroughFactor * 0.95;
    for (const p of this.particles) {
      p.xNorm += p.speed * speedMult * dt;
      if (p.xNorm > 1) {
        p.xNorm -= 1;
        p.yNorm = 0.2 + Math.random() * 0.6;
      }
    }

    // Turn red while pushing from High -> Breakthrough, then fade back to neon blue/purple + 3s red loop
    const targetDragRed =
      this.isDragging && e > 0.68 ? clamp((e - 0.68) / 0.24, 0, 1) : 0;
    this.dragRed = lerp(this.dragRed, targetDragRed, 1 - Math.exp(-14 * dt));

    let waveIntensity = 0;
    let waveCenter = 0;
    if (this.redWaveActive) {
      const elapsed = this.time - this.redWaveStart;
      if (elapsed >= this.redWaveDuration) {
        this.redWaveActive = false;
        if (this.effort === "breakthrough" && e >= 0.9) {
          this.nextRedWaveAt = this.time + 3.0;
        }
      } else {
        const p = elapsed / this.redWaveDuration;
        waveCenter = Math.min(1.25, p * 1.55);
        waveIntensity = p < 0.25 ? p / 0.25 : Math.max(0, 1 - (p - 0.25) / 0.75);
      }
    } else if (
      this.effort === "breakthrough" &&
      e >= 0.92 &&
      !this.isDragging &&
      this.time >= this.nextRedWaveAt
    ) {
      this.triggerBreakthroughWave();
    }

    const totalRed = Math.max(this.dragRed, waveIntensity);
    const isRedClass = totalRed > 0.35;
    if (isRedClass !== this.lastRedClass) {
      this.lastRedClass = isRedClass;
      this.trackShell.classList.toggle("is-red-wave", isRedClass);
    }

    // Update thumb & canvas in the exact same frame for 0ms sync
    const usableTravel = Math.max(0, this.trackWidth - 28);
    const thumbX = Math.round((1 + usableTravel * e) * 100) / 100;
    if (Math.abs(thumbX - this.lastThumbX) > 0.01) {
      this.lastThumbX = thumbX;
      this.thumbEl.style.setProperty("--thumb-x", `${thumbX}px`);
    }

    this.renderMeta(e);
    this.drawTrack(e, thumbX, totalRed, waveCenter);

    requestAnimationFrame((ts) => this.frame(ts));
  }

  drawTrack(e, thumbX, waveIntensity, waveCenter) {
    const ctx = this.ctx;
    const w = this.trackWidth;
    const h = this.trackHeight;
    const breakthroughFactor = Math.max(0, (e - 0.72) / 0.28);

    const r = Math.round(lerp(this.currentPalette.r, RED_WAVE_COLOR.r, waveIntensity * 0.9));
    const g = Math.round(lerp(this.currentPalette.g, RED_WAVE_COLOR.g, waveIntensity * 0.9));
    const b = Math.round(lerp(this.currentPalette.b, RED_WAVE_COLOR.b, waveIntensity * 0.9));
    const r2 = Math.round(lerp(this.currentPalette.r2, RED_WAVE_COLOR.r2, waveIntensity * 0.9));
    const g2 = Math.round(lerp(this.currentPalette.g2, RED_WAVE_COLOR.g2, waveIntensity * 0.9));
    const b2 = Math.round(lerp(this.currentPalette.b2, RED_WAVE_COLOR.b2, waveIntensity * 0.9));
    const darkR = Math.round(this.currentPalette.darkR);
    const darkG = Math.round(this.currentPalette.darkG);
    const darkB = Math.round(this.currentPalette.darkB);

    ctx.clearRect(0, 0, w, h);

    // Fill ends smoothly at the right edge of the 26px thumb
    const fillW = Math.min(w, thumbX + 27);
    const radius = h / 2;

    ctx.save();
    ctx.beginPath();
    ctx.roundRect(0, 0, fillW, h, radius);
    ctx.clip();

    // 1. Base neon bar gradient
    const barGrad = ctx.createLinearGradient(0, 0, fillW, 0);
    if (breakthroughFactor > 0.02) {
      barGrad.addColorStop(0, `rgba(${darkR}, ${darkG}, ${darkB}, ${0.88 + breakthroughFactor * 0.1})`);
      barGrad.addColorStop(0.45, `rgba(${r2}, ${g2}, ${b2}, 0.86)`);
      barGrad.addColorStop(0.84, `rgba(${r}, ${g}, ${b}, 0.96)`);
      barGrad.addColorStop(1, `rgba(255, 255, 255, ${0.42 + breakthroughFactor * 0.3})`);
    } else {
      barGrad.addColorStop(0, `rgba(${r2}, ${g2}, ${b2}, ${0.7 + e * 0.22})`);
      barGrad.addColorStop(0.76, `rgba(${r}, ${g}, ${b}, ${0.84 + e * 0.14})`);
      barGrad.addColorStop(
        1,
        `rgba(${Math.min(255, r + 45)}, ${Math.min(255, g + 45)}, ${Math.min(255, b + 45)}, 0.98)`
      );
    }
    ctx.fillStyle = barGrad;
    ctx.fillRect(0, 0, fillW, h);

    // 2. Darker concentrated core at High / Breakthrough
    if (e > 0.55) {
      const coreAlpha = Math.min(0.65, ((e - 0.55) / 0.45) * 0.65) * (1 - waveIntensity * 0.55);
      const coreGrad = ctx.createLinearGradient(0, 0, 0, h);
      coreGrad.addColorStop(0, `rgba(${r}, ${g}, ${b}, 0.16)`);
      coreGrad.addColorStop(0.5, `rgba(4, 4, 10, ${coreAlpha})`);
      coreGrad.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0.2)`);
      ctx.fillStyle = coreGrad;
      ctx.fillRect(0, 0, fillW, h);
    }

    // 3. Sudden sweeping red surge wave on Breakthrough
    if (waveIntensity > 0.01) {
      const waveX = waveCenter * fillW;
      const waveWidth = fillW * 0.52;
      const waveGrad = ctx.createLinearGradient(waveX - waveWidth, 0, waveX + waveWidth, 0);
      waveGrad.addColorStop(0, "rgba(255, 30, 66, 0)");
      waveGrad.addColorStop(0.45, `rgba(255, 42, 75, ${0.72 * waveIntensity})`);
      waveGrad.addColorStop(0.55, `rgba(255, 160, 175, ${0.88 * waveIntensity})`);
      waveGrad.addColorStop(1, "rgba(255, 30, 66, 0)");
      ctx.fillStyle = waveGrad;
      ctx.fillRect(0, 0, fillW, h);
    }

    // 4. Tiered particles (0 at Low, ~8 at Medium, ~11 (+40%) at High, ~26 at Breakthrough)
    const activeCount = getTargetParticleCount(e);
    const availableLen = Math.max(0, fillW - 22);
    if (activeCount > 0 && availableLen > 12) {
      for (let i = 0; i < activeCount; i++) {
        const p = this.particles[i];
        const px = 8 + p.xNorm * Math.max(4, availableLen - 10);
        const waveY = Math.sin(this.time * (1.7 + e * 2.1) + p.phase) * p.driftAmp;
        const py = p.yNorm * h + waveY;
        const twinkle = 0.55 + 0.45 * Math.sin(this.time * p.twinkleSpeed + p.phase);
        const alpha = Math.min(0.98, (0.45 + e * 0.52) * twinkle);

        if (e > 0.48) {
          const trailLen = 6 + e * 12 + breakthroughFactor * 10;
          const trailGrad = ctx.createLinearGradient(px - trailLen, py, px, py);
          trailGrad.addColorStop(0, `rgba(${r}, ${g}, ${b}, 0)`);
          trailGrad.addColorStop(1, `rgba(255, 255, 255, ${alpha * 0.65})`);
          ctx.strokeStyle = trailGrad;
          ctx.lineWidth = p.size * 0.85;
          ctx.lineCap = "round";
          ctx.beginPath();
          ctx.moveTo(px - trailLen, py);
          ctx.lineTo(px, py);
          ctx.stroke();
        }

        ctx.fillStyle = `rgba(255, 255, 255, ${alpha})`;
        ctx.beginPath();
        ctx.arc(px, py, p.size * (0.78 + e * 0.25), 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // 5. Crisp top specular highlight
    const sheen = ctx.createLinearGradient(0, 0, 0, h * 0.44);
    sheen.addColorStop(0, "rgba(255, 255, 255, 0.22)");
    sheen.addColorStop(1, "rgba(255, 255, 255, 0)");
    ctx.fillStyle = sheen;
    ctx.fillRect(0, 0, fillW, h * 0.44);

    ctx.restore();
  }
}

const selector = new ClusterModelSelector({
  model: "AUTO",
  effort: "medium",
});

promptInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    promptForm.requestSubmit();
  }
});

promptForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const value = promptInput.value.trim();

  if (!value) {
    promptStatus.textContent = "Enter an idea to get started.";
    promptInput.focus();
    return;
  }

  const modeSummary =
    selector.model === "AUTO"
      ? "AUTO"
      : `${selector.model} (${getTierById(selector.effort).label} effort)`;

  promptStatus.textContent = `Queued [${modeSummary}]: "${value}"`;
  promptInput.value = "";
  selector.closeAll();
});

/* =========================================================
   02 ABOUT CLUSTER STUDIO — BEFORE / INSIDE SWITCHER
   ========================================================= */
function initAboutSwitcher() {
  const canvas = document.getElementById("about-canvas");
  const buttons = document.querySelectorAll(".seg-btn");
  if (!canvas || !buttons.length) return;

  buttons.forEach((btn) => {
    btn.addEventListener("click", () => {
      const mode = btn.dataset.mode;
      canvas.setAttribute("data-mode", mode);
      buttons.forEach((b) => {
        const active = b === btn;
        b.classList.toggle("active", active);
        b.setAttribute("aria-selected", String(active));
      });
    });
  });
}

/* =========================================================
   03 SPARK INTELLIGENCE — AURA & PRISM ROUTING SANDBOX
   ========================================================= */
function initIntelligenceSandbox() {
  const sandbox = document.getElementById("intel-sandbox");
  const promptBtns = document.querySelectorAll(".intel-prompt");
  const switchBtns = document.querySelectorAll(".engine-switch-btn");
  const cardAura = document.getElementById("card-aura");
  const cardPrism = document.getElementById("card-prism");
  const inputLabel = document.getElementById("flow-input-label");
  const routeMode = document.getElementById("flow-route-mode");
  const outputPreview = document.getElementById("flow-output-preview");
  if (!sandbox) return;

  function setEngineState(engine, taskText, modeText, outputText) {
    sandbox.setAttribute("data-active-engine", engine);
    cardAura.classList.toggle("active", engine === "aura");
    cardPrism.classList.toggle("active", engine === "prism");

    switchBtns.forEach((b) => {
      const active = b.dataset.switchEngine === engine;
      b.classList.toggle("active", active);
      b.setAttribute("aria-selected", String(active));
    });

    if (taskText) inputLabel.textContent = `"${taskText}"`;
    if (modeText) routeMode.textContent = modeText;
    if (outputText) outputPreview.textContent = outputText;
  }

  promptBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      promptBtns.forEach((b) => b.classList.toggle("active", b === btn));
      setEngineState(
        btn.dataset.engine,
        btn.dataset.task,
        btn.dataset.mode,
        btn.dataset.output
      );
    });
  });

  switchBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      const engine = btn.dataset.switchEngine;
      const matchingPrompt = Array.from(promptBtns).find(
        (p) => p.dataset.engine === engine
      );
      if (matchingPrompt) {
        matchingPrompt.click();
      } else {
        setEngineState(engine);
      }
    });
  });
}

/* =========================================================
   04 CREATIVE UNIVERSE — INTERACTIVE CAPABILITY EXPLORER
   ========================================================= */
function initCreativeUniverse() {
  const tabs = document.querySelectorAll(".uni-tab");
  const panels = document.querySelectorAll(".uni-panel");
  const captionEl = document.getElementById("uni-caption");
  const tagEl = document.getElementById("uni-engine-tag");
  if (!tabs.length) return;

  const metaByCap = {
    create: {
      caption: "Turn an initial idea into something worth creating.",
      tag: "WORKSPACE · CREATE",
    },
    research: {
      caption: "Explore topics. Understand the details. Research with context.",
      tag: "WORKSPACE · RESEARCH",
    },
    analyze: {
      caption: "Understand what works and what deserves improvement.",
      tag: "WORKSPACE · ANALYZE",
    },
    discover: {
      caption: "Find new directions for your next creative idea.",
      tag: "WORKSPACE · DISCOVER",
    },
  };

  function activateCap(cap) {
    tabs.forEach((t) => {
      const active = t.dataset.cap === cap;
      t.classList.toggle("active", active);
      t.setAttribute("aria-selected", String(active));
    });
    panels.forEach((p) => {
      p.classList.toggle("active", p.dataset.panel === cap);
    });
    const info = metaByCap[cap] || metaByCap.create;
    captionEl.textContent = info.caption;
    tagEl.textContent = info.tag;
  }

  tabs.forEach((tab) => {
    tab.addEventListener("click", () => activateCap(tab.dataset.cap));
  });

  // CREATE sub-interaction: Draft vs Refined script
  const draftBtns = document.querySelectorAll("[data-draft]");
  const scriptOutput = document.getElementById("create-script-output");
  const scriptSnippets = {
    draft: `
      <p class="script-line"><span class="script-tag">[00:00]</span> Before you even hit record, your topic is in one app, your notes in another, and your feedback somewhere else.</p>
      <p class="script-line"><span class="script-tag">[00:14]</span> Let’s walk through a simpler workflow built around keeping every stage connected.</p>
    `,
    refined: `
      <p class="script-line"><span class="script-tag">[00:00]</span> Six open tabs before you record a single frame—that’s where most solo creator hours quietly disappear.</p>
      <p class="script-line"><span class="script-tag">[00:11]</span> Here’s how keeping research, hooks, and cut feedback in one place changes the entire loop.</p>
    `,
  };
  draftBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      draftBtns.forEach((b) => b.classList.toggle("active", b === btn));
      if (scriptOutput) scriptOutput.innerHTML = scriptSnippets[btn.dataset.draft] || scriptSnippets.draft;
    });
  });

  // RESEARCH sub-interaction: Citation pins
  const citePins = document.querySelectorAll(".cite-pin");
  const sourceItems = document.querySelectorAll("[data-cite-card]");
  citePins.forEach((pin) => {
    pin.addEventListener("click", () => {
      const id = pin.dataset.cite;
      citePins.forEach((p) => p.classList.toggle("active", p.dataset.cite === id));
      sourceItems.forEach((card) =>
        card.classList.toggle("active", card.dataset.citeCard === id)
      );
    });
  });

  // ANALYZE sub-interaction: Timeline marker scrub
  const scrubBtns = document.querySelectorAll(".scrub-point");
  const markerLabel = document.getElementById("analyze-marker-label");
  const detailTitle = document.getElementById("analyze-detail-title");
  const detailText = document.getElementById("analyze-detail-text");
  const analyzeStates = {
    hook: {
      marker: "00:00 — Opening Hook Inspection",
      title: "Hook Evaluation",
      text: "Inspect how clearly the opening seconds establish viewer curiosity, visual pacing, and topic stakes before the main segment begins.",
    },
    feedback: {
      marker: "00:28 — Pacing & Structure Note",
      title: "Improvement Feedback",
      text: "Identify where explanations drag, transitions lose momentum, or visual cutaways can reinforce the core point.",
    },
    sources: {
      marker: "00:54 — Claim & Context Review",
      title: "Source Verification",
      text: "Review factual statements against attached references so supporting evidence is clear before publishing.",
    },
  };
  scrubBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      scrubBtns.forEach((b) => b.classList.toggle("active", b === btn));
      const state = analyzeStates[btn.dataset.scrub] || analyzeStates.hook;
      if (markerLabel) markerLabel.textContent = state.marker;
      if (detailTitle) detailTitle.textContent = state.title;
      if (detailText) detailText.textContent = state.text;
    });
  });

  // DISCOVER sub-interaction: YouTube vs Short-Form directions
  const formatBtns = document.querySelectorAll("[data-format]");
  const discoverFeed = document.getElementById("discover-feed");
  const discoverSets = {
    youtube: [
      {
        dir: "Creative Direction",
        title: "Behind-the-scenes solo workflow breakdowns",
        note: "Clear visual walkthroughs showing research-to-publish steps",
      },
      {
        dir: "Educational Angle",
        title: "Comparing lightweight vs deep reasoning prompts",
        note: "Practical demonstrations of task-specific AI routing",
      },
      {
        dir: "Series Format",
        title: "Pre-publish script & hook teardown episodes",
        note: "Structured critique focusing on clarity and source checks",
      },
    ],
    short: [
      {
        dir: "Short-Form Hook",
        title: "60-second opening rewrite & pacing fix",
        note: "Fast before/after visual comparison for vertical feeds",
      },
      {
        dir: "Quick Breakdown",
        title: "One topic, three creator angles in 45 seconds",
        note: "Turn a single research thread into distinct formats",
      },
      {
        dir: "Checklist Reel",
        title: "3-point pre-upload review before hitting publish",
        note: "Hook check, pacing trim, and claim verification",
      },
    ],
  };
  formatBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      formatBtns.forEach((b) => b.classList.toggle("active", b === btn));
      const list = discoverSets[btn.dataset.format] || discoverSets.youtube;
      if (!discoverFeed) return;
      discoverFeed.innerHTML = list
        .map(
          (item) => `
          <div class="discover-item">
            <span class="discover-dir">${item.dir}</span>
            <strong>${item.title}</strong>
            <span class="discover-note">${item.note}</span>
          </div>`
        )
        .join("");
    });
  });
}

/* =========================================================
   05 FINAL CTA — LIGHTWEIGHT CURSOR-REACTIVE DOT MATRIX
   ========================================================= */
function initCtaDotMatrix() {
  const canvas = document.getElementById("cta-dot-canvas");
  if (!canvas) return;
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

  const ctx = canvas.getContext("2d");
  const section = canvas.parentElement;
  let width = 800;
  let height = 400;
  let pointerX = -999;
  let pointerY = -999;
  let isVisible = false;
  let rafId = null;

  function resize() {
    width = section.clientWidth;
    height = section.clientHeight;
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    draw();
  }

  function draw() {
    ctx.clearRect(0, 0, width, height);
    const gap = 26;
    const radius = 120;
    for (let x = gap / 2; x < width; x += gap) {
      for (let y = gap / 2; y < height; y += gap) {
        const dx = x - pointerX;
        const dy = y - pointerY;
        const dist = Math.hypot(dx, dy);
        const influence = Math.max(0, 1 - dist / radius);
        const alpha = 0.1 + influence * 0.48;
        const r = 1 + influence * 1.1;
        ctx.fillStyle = influence > 0.1
          ? `rgba(126, 238, 255, ${alpha})`
          : `rgba(255, 255, 255, ${alpha})`;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    rafId = null;
  }

  function scheduleDraw() {
    if (!isVisible || rafId) return;
    rafId = requestAnimationFrame(draw);
  }

  section.addEventListener("pointermove", (event) => {
    const rect = section.getBoundingClientRect();
    pointerX = event.clientX - rect.left;
    pointerY = event.clientY - rect.top;
    scheduleDraw();
  });

  section.addEventListener("pointerleave", () => {
    pointerX = -999;
    pointerY = -999;
    scheduleDraw();
  });

  const observer = new IntersectionObserver((entries) => {
    isVisible = entries[0]?.isIntersecting || false;
    if (isVisible) draw();
  });
  observer.observe(section);

  window.addEventListener("resize", resize);
  resize();
}

/* =========================================================
   MODALS, CMD+K PALETTE & SCROLL REVEAL
   ========================================================= */
function initLoginModal() {
  const modal = document.getElementById("login-modal");
  const openBtn = document.getElementById("open-login-btn");
  const closeBtn = document.getElementById("close-login-btn");
  const form = document.getElementById("login-form");
  const emailInput = document.getElementById("login-email");
  const feedback = document.getElementById("login-feedback");
  if (!modal) return;

  function setModalOpen(isOpen) {
    modal.classList.toggle("open", isOpen);
    modal.setAttribute("aria-hidden", String(!isOpen));
    if (isOpen) {
      feedback.textContent = "";
      setTimeout(() => emailInput?.focus(), 60);
    }
  }

  openBtn?.addEventListener("click", () => setModalOpen(true));
  closeBtn?.addEventListener("click", () => setModalOpen(false));
  modal.addEventListener("click", (event) => {
    if (event.target === modal) setModalOpen(false);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && modal.classList.contains("open")) {
      setModalOpen(false);
    }
  });

  form?.addEventListener("submit", (event) => {
    event.preventDefault();
    const email = emailInput.value.trim();
    if (!email) return;
    feedback.textContent = `Beta access request noted for ${email}.`;
    form.reset();
  });
}

function initCommandPalette() {
  const modal = document.getElementById("cmd-modal");
  const closeBtn = document.getElementById("close-cmd-btn");
  const jumpItems = document.querySelectorAll(".cmd-item");
  if (!modal) return;

  function setOpen(isOpen) {
    modal.classList.toggle("open", isOpen);
    modal.setAttribute("aria-hidden", String(!isOpen));
  }

  document.addEventListener("keydown", (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
      event.preventDefault();
      setOpen(!modal.classList.contains("open"));
    } else if (event.key === "Escape" && modal.classList.contains("open")) {
      setOpen(false);
    }
  });

  closeBtn?.addEventListener("click", () => setOpen(false));
  modal.addEventListener("click", (event) => {
    if (event.target === modal) setOpen(false);
  });

  jumpItems.forEach((item) => {
    item.addEventListener("click", () => {
      const target = document.querySelector(item.dataset.jump);
      setOpen(false);
      target?.scrollIntoView({ behavior: "smooth" });
    });
  });
}

function initScrollReveal() {
  const sections = document.querySelectorAll(".reveal-on-scroll");
  if (!sections.length) return;

  const observer = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          entry.target.classList.add("is-visible");
          observer.unobserve(entry.target);
        }
      });
    },
    { threshold: 0.1 }
  );

  sections.forEach((sec) => observer.observe(sec));
}

initAboutSwitcher();
initIntelligenceSandbox();
initCreativeUniverse();
initCtaDotMatrix();
initLoginModal();
initCommandPalette();
initScrollReveal();
