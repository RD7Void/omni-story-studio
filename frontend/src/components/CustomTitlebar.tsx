// frontend/src/components/CustomTitlebar.tsx
import React from "react";
import { Minus, Square, X } from "lucide-react";

declare global {
  interface Window {
    ipc?: {
      postMessage: (msg: string) => void;
    };
  }
}

interface Props {
  title: string;
  meta?: string;
  onRightSlot?: React.ReactNode;
}

export const CustomTitlebar: React.FC<Props> = ({ title, meta, onRightSlot }) => {
  const sendIpc = (cmd: string) => {
    try {
      window.ipc?.postMessage(cmd);
    } catch {
      // ignore outside desktop webview
    }
  };

  return (
    <div
      className="custom-titlebar"
      onMouseDown={(e) => {
        // Inicia arraste nativo da janela apenas ao clicar na área livre da barra
        const target = e.target as HTMLElement;
        if (target.closest("button, a, input, select")) return;
        if (e.button === 0) {
          if (e.detail === 2) {
            sendIpc("maximize");
          } else {
            sendIpc("drag");
          }
        }
      }}
    >
      <div className="titlebar-brand">
        <img src="/omni-icon.png" alt="" className="titlebar-icon" />
        <span className="titlebar-title">{title}</span>
        {meta && <span className="titlebar-meta">{meta}</span>}
      </div>

      <div className="titlebar-right">
        {onRightSlot}
        <div className="win-controls" aria-label="Controles da janela">
          <button
            type="button"
            className="win-btn"
            aria-label="Minimizar"
            onClick={() => sendIpc("minimize")}
          >
            <Minus size={14} strokeWidth={1.5} />
          </button>
          <button
            type="button"
            className="win-btn"
            aria-label="Maximizar ou restaurar"
            onClick={() => sendIpc("maximize")}
          >
            <Square size={12} strokeWidth={1.5} />
          </button>
          <button
            type="button"
            className="win-btn win-btn-close"
            aria-label="Fechar"
            onClick={() => sendIpc("close")}
          >
            <X size={14} strokeWidth={1.5} />
          </button>
        </div>
      </div>
    </div>
  );
};
