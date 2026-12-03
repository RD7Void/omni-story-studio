// frontend/src/components/HalftoneReveal.tsx
import React, { useEffect, useRef } from "react";

interface Props {
  imageSrc: string;
  dotSpacing?: number;
  opacity?: number;
}

/**
 * Efeito Halftone Reveal (inspirado em reactbits.dev/animations/halftone-reveal):
 * projeta a ilustração de fundo através de uma matriz de pontos halftone que
 * se revela suavemente na entrada e reage de forma sutil ao cursor.
 */
export const HalftoneReveal: React.FC<Props> = ({
  imageSrc,
  dotSpacing = 9,
  opacity = 0.22,
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let animId = 0;
    let disposed = false;
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.src = imageSrc;

    const pointer = { x: -9999, y: -9999 };
    const onMove = (e: MouseEvent) => {
      const rect = canvas.getBoundingClientRect();
      pointer.x = e.clientX - rect.left;
      pointer.y = e.clientY - rect.top;
    };
    window.addEventListener("mousemove", onMove, { passive: true });

    let samples: Array<{ x: number; y: number; luma: number; r: number; g: number; b: number }> = [];
    let width = 0;
    let height = 0;
    const startTime = performance.now();

    const rebuildSamples = () => {
      const parent = canvas.parentElement;
      if (!parent || !img.complete || img.naturalWidth === 0) return;
      width = parent.clientWidth;
      height = parent.clientHeight;
      if (width <= 0 || height <= 0) return;

      canvas.width = width;
      canvas.height = height;

      const off = document.createElement("canvas");
      off.width = width;
      off.height = height;
      const octx = off.getContext("2d");
      if (!octx) return;

      // Posiciona a personagem à direita preservando proporção (cover)
      const scale = Math.max(width / img.naturalWidth, height / img.naturalHeight);
      const dw = img.naturalWidth * scale;
      const dh = img.naturalHeight * scale;
      const dx = (width - dw) * 0.65;
      const dy = (height - dh) * 0.35;
      octx.drawImage(img, dx, dy, dw, dh);

      const data = octx.getImageData(0, 0, width, height).data;
      const next: typeof samples = [];
      for (let y = dotSpacing / 2; y < height; y += dotSpacing) {
        for (let x = dotSpacing / 2; x < width; x += dotSpacing) {
          const px = Math.min(width - 1, Math.floor(x));
          const py = Math.min(height - 1, Math.floor(y));
          const idx = (py * width + px) * 4;
          const r = data[idx];
          const g = data[idx + 1];
          const b = data[idx + 2];
          const luma = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
          if (luma > 0.08) {
            next.push({ x, y, luma, r, g, b });
          }
        }
      }
      samples = next;
    };

    const render = (now: number) => {
      if (disposed) return;
      ctx.clearRect(0, 0, width, height);

      const elapsed = (now - startTime) / 1000;
      const revealProgress = Math.min(1, elapsed / 1.6);
      const maxRadius = dotSpacing * 0.48;

      for (let i = 0; i < samples.length; i++) {
        const s = samples[i];
        // Onda diagonal de revelação inicial
        const diag = (s.x / Math.max(1, width) + s.y / Math.max(1, height)) * 0.5;
        const localReveal = Math.max(0, Math.min(1, (revealProgress - diag * 0.55) / 0.45));
        if (localReveal <= 0.01) continue;

        const dx = s.x - pointer.x;
        const dy = s.y - pointer.y;
        const dist = Math.hypot(dx, dy);
        const boost = dist < 160 ? 1 + (1 - dist / 160) * 0.35 : 1;

        const radius = Math.min(maxRadius * 1.15, s.luma * maxRadius * localReveal * boost);
        if (radius < 0.4) continue;

        // Tonalidade grafite-violeta discreta
        const vr = Math.min(255, Math.round(s.r * 0.72 + 124 * 0.28));
        const vg = Math.min(255, Math.round(s.g * 0.65 + 58 * 0.2));
        const vb = Math.min(255, Math.round(s.b * 0.8 + 237 * 0.32));

        ctx.fillStyle = `rgb(${vr},${vg},${vb})`;
        ctx.beginPath();
        ctx.arc(s.x, s.y, radius, 0, Math.PI * 2);
        ctx.fill();
      }

      animId = requestAnimationFrame(render);
    };

    img.onload = () => {
      rebuildSamples();
      animId = requestAnimationFrame(render);
    };

    const onResize = () => rebuildSamples();
    window.addEventListener("resize", onResize);

    return () => {
      disposed = true;
      cancelAnimationFrame(animId);
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("resize", onResize);
    };
  }, [imageSrc, dotSpacing]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      style={{
        position: "absolute",
        inset: 0,
        width: "100%",
        height: "100%",
        pointerEvents: "none",
        opacity,
        zIndex: 0,
      }}
    />
  );
};
