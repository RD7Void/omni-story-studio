// TypeScript/React: FlowCredits.tsx — Omni Story Studio
import React, { useCallback, useEffect, useRef, useState } from "react";

type CreditStatus = { balance: number | null; cost?: number; token?: string; scene?: number };

export function FlowCredits({ projectId }: { projectId: string }) {
  const [status, setStatus] = useState<CreditStatus | null>(null);
  const [input, setInput] = useState("");
  const [budget, setBudget] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [answered, setAnswered] = useState("");
  const busy = useRef(false);
  const endpoint = "/api/projects/" + encodeURIComponent(projectId) + "/flow-credits";

  useEffect(() => {
    let active = true;
    const refresh = async () => {
      try {
        const response = await fetch(endpoint);
        if (active && response.ok) setStatus(await response.json());
      } catch {
        // The panel retries on the next refresh.
      }
    };
    void refresh();
    const timer = window.setInterval(refresh, 800);
    return () => { active = false; window.clearInterval(timer); };
  }, [endpoint]);

  const respond = useCallback(async (approve: boolean) => {
    if (busy.current || !status?.token || status.cost == null || status.token === answered) return;
    busy.current = true;
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: status.token, cost: status.cost, approve }),
      });
      if (!response.ok) throw new Error((await response.json()).detail || "Falha ao responder ao Flow.");
      setAnswered(status.token);
      const cost = status.cost;
      if (approve) setBudget(previous => previous == null ? null : Math.max(0, previous - cost));
      setError("");
    } catch (err) {
      setError((err as Error).message);
      setBudget(null);
    } finally {
      busy.current = false;
    }
  }, [endpoint, status, answered]);

  useEffect(() => {
    if (budget != null && status?.token && status.cost != null && status.cost <= budget) {
      void respond(true);
    }
  }, [budget, status, respond]);

  const pending = status?.token && status.token !== answered;
  return (
    <div className="alert alert-purple" style={{ display: "grid", gap: 8 }}>
      <div className="row-gap">
        <strong>Créditos do Flow</strong>
        <span>{status?.balance == null ? "Saldo ainda indisponível" : status.balance.toLocaleString("pt-BR") + " disponíveis"}</span>
      </div>
      <div className="row-gap">
        {budget == null ? <>
          <span>Perguntar antes de cada vídeo.</span>
          <input className="mini-select" type="number" min="1" step="1" value={input}
            aria-label="Limite de créditos para aprovação automática" placeholder="Limite de créditos"
            onChange={event => setInput(event.target.value)} />
          <button className="btn btn-sm" type="button" disabled={!Number.isSafeInteger(Number(input)) || Number(input) < 1}
            onClick={() => setBudget(Number(input))}>Sempre aprovar até o limite</button>
        </> : <>
          <span>Aprovação automática nesta sessão. Limite restante: {budget} créditos.</span>
          <button className="btn btn-sm" type="button" onClick={() => setBudget(null)}>Perguntar por vídeo</button>
        </>}
      </div>
      {pending && <div className="row-gap">
        <span>Cena {status.scene}: {status.cost} créditos.</span>
        <button className="btn btn-primary btn-sm" type="button" onClick={() => void respond(true)}>Aprovar cena</button>
        <button className="btn btn-sm" type="button" onClick={() => void respond(false)}>Recusar</button>
      </div>}
      {error && <span role="alert">{error}</span>}
    </div>
  );
}
