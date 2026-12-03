// TypeScript/React — ContextMenu.tsx — WebView2
import React, { useEffect, useState } from "react";

type Menu = {
  x: number;
  y: number;
  target: HTMLElement;
  selectableBlock: HTMLElement | null;
  editable: boolean;
  selected: boolean;
};

function isEditableElement(el: EventTarget | null): el is HTMLElement {
  if (!(el instanceof HTMLElement)) return false;
  return (
    el instanceof HTMLTextAreaElement ||
    (el instanceof HTMLInputElement &&
      ["text", "search", "url", "email", "password", "number"].includes(el.type)) ||
    el.isContentEditable
  );
}

export function ContextMenu() {
  const [menu, setMenu] = useState<Menu | null>(null);

  useEffect(() => {
    const open = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target) return;
      if (event.defaultPrevented || target.closest("[data-chat-item]")) {
        setMenu(null);
        return;
      }

      event.preventDefault();

      const editable = isEditableElement(target);
      const selectableBlock = target.closest(
        ".msg-user-text, .chat-selectable, .msg-assistant .alert, .msg-assistant .muted"
      ) as HTMLElement | null;

      // Bloqueia menu de texto em áreas do painel que não são chat nem campos editáveis
      if (!editable && !selectableBlock) {
        setMenu(null);
        return;
      }

      const selected =
        editable && (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)
          ? target.selectionStart !== target.selectionEnd
          : Boolean(window.getSelection()?.toString());

      setMenu({
        x: Math.min(event.clientX, window.innerWidth - 170),
        y: Math.min(event.clientY, window.innerHeight - 145),
        target,
        selectableBlock,
        editable,
        selected,
      });
    };

    const close = () => setMenu(null);

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        close();
        return;
      }
      // Impede Ctrl+A de selecionar o painel inteiro fora de campos de texto
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a" && !isEditableElement(document.activeElement)) {
        e.preventDefault();
      }
    };

    document.addEventListener("contextmenu", open);
    document.addEventListener("click", close);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("blur", close);
    return () => {
      document.removeEventListener("contextmenu", open);
      document.removeEventListener("click", close);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("blur", close);
    };
  }, []);

  if (!menu) return null;

  const runEditableAction = async (cmd: "cut" | "copy" | "paste" | "selectAll") => {
    menu.target.focus();
    if (cmd === "paste" && navigator.clipboard?.readText) {
      try {
        const text = await navigator.clipboard.readText();
        if (menu.target instanceof HTMLTextAreaElement || menu.target instanceof HTMLInputElement) {
          const start = menu.target.selectionStart ?? menu.target.value.length;
          const end = menu.target.selectionEnd ?? menu.target.value.length;
          menu.target.setRangeText(text, start, end, "end");
          menu.target.dispatchEvent(new Event("input", { bubbles: true }));
          setMenu(null);
          return;
        }
      } catch {
        // fallback para execCommand
      }
    }
    document.execCommand(cmd);
    setMenu(null);
  };

  const runChatAction = (cmd: "copy" | "selectAll") => {
    if (cmd === "selectAll" && menu.selectableBlock) {
      const range = document.createRange();
      range.selectNodeContents(menu.selectableBlock);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
    } else if (cmd === "copy") {
      document.execCommand("copy");
    }
    setMenu(null);
  };

  return (
    <div
      className="context-menu"
      role="menu"
      style={{ left: menu.x, top: menu.y }}
      onMouseDown={(e) => e.preventDefault()}
    >
      {menu.editable ? (
        <>
          <button role="menuitem" disabled={!menu.selected} onClick={() => runEditableAction("cut")}>
            Recortar
          </button>
          <button role="menuitem" disabled={!menu.selected} onClick={() => runEditableAction("copy")}>
            Copiar
          </button>
          <button role="menuitem" onClick={() => runEditableAction("paste")}>
            Colar
          </button>
          <button role="menuitem" onClick={() => runEditableAction("selectAll")}>
            Selecionar tudo
          </button>
        </>
      ) : (
        <>
          <button role="menuitem" disabled={!menu.selected} onClick={() => runChatAction("copy")}>
            Copiar
          </button>
          <button role="menuitem" onClick={() => runChatAction("selectAll")}>
            Selecionar texto do chat
          </button>
        </>
      )}
    </div>
  );
}
