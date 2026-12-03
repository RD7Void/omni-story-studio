// frontend/src/components/TechText.tsx
import React, { useEffect, useState } from "react";

interface Props {
  text: string;
  durationMs?: number;
  delayMs?: number;
  className?: string;
}

const GLYPHS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789/_-:#[]";

/**
 * Efeito Tech Text (inspirado em reactbits.dev/text-animations/tech-text):
 * decodifica o texto progressivamente a partir de glifos técnicos monoespaçados.
 */
export const TechText: React.FC<Props> = ({
  text,
  durationMs = 1100,
  delayMs = 120,
  className,
}) => {
  const [output, setOutput] = useState<string>(() =>
    text.replace(/[^\s]/g, "_")
  );

  useEffect(() => {
    let raf = 0;
    const start = performance.now() + delayMs;

    const tick = (now: number) => {
      if (now < start) {
        raf = requestAnimationFrame(tick);
        return;
      }
      const progress = Math.min(1, (now - start) / durationMs);
      const lockedCount = Math.floor(progress * text.length);

      let next = "";
      for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (ch === " ") {
          next += " ";
        } else if (i < lockedCount) {
          next += ch;
        } else {
          const idx = Math.floor((now / 36 + i * 7) % GLYPHS.length);
          next += GLYPHS[idx];
        }
      }
      setOutput(next);

      if (progress < 1) {
        raf = requestAnimationFrame(tick);
      } else {
        setOutput(text);
      }
    };

    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [text, durationMs, delayMs]);

  return <span className={className}>{output}</span>;
};
