// frontend/src/components/SplashScreen.tsx
import React, { useEffect, useState } from "react";
import { ElectricLogo } from "./ElectricLogo";
import { TechText } from "./TechText";

interface Props {
  onDone: () => void;
}

export const SplashScreen: React.FC<Props> = ({ onDone }) => {
  const [fading, setFading] = useState(false);

  useEffect(() => {
    const t1 = window.setTimeout(() => setFading(true), 2100);
    const t2 = window.setTimeout(() => onDone(), 2480);
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
  }, [onDone]);

  return (
    <div
      className={`splash-overlay ${fading ? "splash-fade" : ""}`}
      onClick={() => {
        setFading(true);
        window.setTimeout(onDone, 220);
      }}
      role="status"
      aria-label="Carregando Omni Story Studio"
    >
      <div className="splash-card">
        <ElectricLogo size={84} />
        <div className="splash-copy">
          <TechText text="Omni Story Studio" durationMs={1100} delayMs={100} className="splash-title" />
          <TechText
            text="GEMINI OMNI FLASH // VIDEO ENGINE"
            durationMs={1250}
            delayMs={320}
            className="splash-sub mono"
          />
          <div className="splash-bar">
            <div className="splash-bar-fill" />
          </div>
        </div>
      </div>
    </div>
  );
};
