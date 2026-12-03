// frontend/src/components/ElectricLogo.tsx
import React, { useEffect, useRef } from "react";

interface Props {
  size?: number;
}

/**
 * Efeito Electric Logo (inspirado em reactbits.dev/animations/electric-logo):
 * traça o emblema do Omni Story Studio com arcos elétricos roxos animados em canvas.
 */
export const ElectricLogo: React.FC<Props> = ({ size = 84 }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = size * dpr;
    canvas.height = size * dpr;
    ctx.scale(dpr, dpr);

    // Polígono geométrico do emblema (hexágono + triângulo play)
    const cx = size / 2;
    const cy = size / 2;
    const r = size * 0.4;
    const hex: Array<[number, number]> = [];
    for (let i = 0; i < 6; i++) {
      const a = (Math.PI / 3) * i - Math.PI / 6;
      hex.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
    }
    const play: Array<[number, number]> = [
      [cx - r * 0.24, cy - r * 0.34],
      [cx + r * 0.4, cy],
      [cx - r * 0.24, cy + r * 0.34],
    ];

    const drawBolt = (
      x1: number,
      y1: number,
      x2: number,
      y2: number,
      jitter: number,
      phase: number,
      color: string,
      width: number
    ) => {
      const steps = 8;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      for (let i = 1; i < steps; i++) {
        const t = i / steps;
        const bx = x1 + (x2 - x1) * t;
        const by = y1 + (y2 - y1) * t;
        const nx = -(y2 - y1);
        const ny = x2 - x1;
        const len = Math.hypot(nx, ny) || 1;
        const disp = Math.sin(phase * 14 + i * 2.7) * Math.cos(phase * 9 - i * 1.9) * jitter;
        ctx.lineTo(bx + (nx / len) * disp, by + (ny / len) * disp);
      }
      ctx.lineTo(x2, y2);
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.stroke();
    };

    let animId = 0;
    const render = (now: number) => {
      const t = now / 1000;
      ctx.clearRect(0, 0, size, size);

      // Base escura do emblema
      ctx.beginPath();
      hex.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
      ctx.closePath();
      ctx.fillStyle = "#16161d";
      ctx.fill();

      // Arcos elétricos no contorno hexagonal
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      for (let i = 0; i < hex.length; i++) {
        const [x1, y1] = hex[i];
        const [x2, y2] = hex[(i + 1) % hex.length];
        drawBolt(x1, y1, x2, y2, 2.4, t + i * 0.4, "rgba(124, 58, 237, 0.55)", 2.6);
        drawBolt(x1, y1, x2, y2, 1.3, t * 1.3 + i, "#c4b5fd", 1.2);
      }

      // Arcos elétricos no triângulo play interno
      for (let i = 0; i < play.length; i++) {
        const [x1, y1] = play[i];
        const [x2, y2] = play[(i + 1) % play.length];
        drawBolt(x1, y1, x2, y2, 1.5, t * 1.2 + i, "#8b5cf6", 2.0);
        drawBolt(x1, y1, x2, y2, 0.8, t * 1.6 + i, "#f5f3ff", 1.0);
      }

      animId = requestAnimationFrame(render);
    };

    animId = requestAnimationFrame(render);
    return () => cancelAnimationFrame(animId);
  }, [size]);

  return <canvas ref={canvasRef} style={{ width: size, height: size, display: "block" }} />;
};
