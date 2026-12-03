// TypeScript/React — StudioPlayer.tsx — WebView2
import React, { useEffect, useRef, useState } from "react";
import { Maximize, Minimize, Pause, Play, Volume2, VolumeX } from "lucide-react";

const clock = (seconds: number) => {
  const total = Math.floor(seconds);
  return Math.floor(total / 60) + ":" + String(total % 60).padStart(2, "0");
};

export function StudioPlayer({ src, label }: { src: string; label: string }) {
  const player = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const [position, setPosition] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [full, setFull] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const update = () => setFull(document.fullscreenElement === player.current);
    document.addEventListener("fullscreenchange", update);
    return () => document.removeEventListener("fullscreenchange", update);
  }, []);

  function toggle() {
    const media = video.current;
    if (!media) return;
    if (media.paused) void media.play().catch(() => setError("Não foi possível iniciar a reprodução."));
    else media.pause();
  }
  function toggleFull() {
    const action = document.fullscreenElement === player.current
      ? document.exitFullscreen() : player.current?.requestFullscreen();
    void action?.catch(() => setError("Tela cheia indisponível."));
  }

  return (
    <div ref={player} className="studio-player" role="group" aria-label={label}>
      <div className="studio-player-screen">
        <video ref={video} src={src} preload="metadata" playsInline
          onLoadedMetadata={event => setDuration(Number.isFinite(event.currentTarget.duration) ? event.currentTarget.duration : 0)}
          onTimeUpdate={event => setPosition(event.currentTarget.currentTime)}
          onPlay={() => { setPlaying(true); setError(""); }}
          onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)}
          onError={() => setError("Não foi possível carregar o vídeo.")}
          onVolumeChange={event => { setVolume(event.currentTarget.volume); setMuted(event.currentTarget.muted); }} />
        {!playing && duration > 0 && <button className="studio-player-center" type="button" onClick={toggle}
          aria-label="Reproduzir vídeo" title="Reproduzir vídeo"><Play size={26} fill="currentColor" /></button>}
      </div>
      {error && <div className="studio-player-error" role="alert">{error}</div>}
      <div className="studio-player-controls">
        <button type="button" className="btn btn-sm studio-player-play" disabled={!duration} onClick={toggle}
          aria-label={playing ? "Pausar" : "Reproduzir"} title={playing ? "Pausar" : "Reproduzir"}>
          {playing ? <Pause size={16} /> : <Play size={16} />}
        </button>
        <span className="mono studio-player-time">{clock(position)} / {clock(duration)}</span>
        <input type="range" className="studio-player-progress" aria-label="Posição do vídeo" min="0" max={duration || 1} step="0.01"
          disabled={!duration} value={Math.min(position, duration)}
          style={{ "--played": (duration ? Math.min(100, 100 * position / duration) : 0) + "%" } as React.CSSProperties} onChange={event => {
            if (video.current) video.current.currentTime = Number(event.currentTarget.value);
            setPosition(Number(event.currentTarget.value));
          }} />
        <button type="button" className="btn btn-sm" aria-label={muted ? "Ativar áudio" : "Silenciar"}
          title={muted ? "Ativar áudio" : "Silenciar"} onClick={() => { if (video.current) video.current.muted = !video.current.muted; }}>
          {muted || volume === 0 ? <VolumeX size={16} /> : <Volume2 size={16} />}
        </button>
        <input type="range" className="studio-player-volume" aria-label="Volume" min="0" max="1" step="0.05"
          value={muted ? 0 : volume} onChange={event => {
            if (video.current) { video.current.volume = Number(event.currentTarget.value); video.current.muted = false; }
          }} />
        <button type="button" className="btn btn-sm" aria-label={full ? "Sair da tela cheia" : "Tela cheia"}
          title={full ? "Sair da tela cheia" : "Tela cheia"} onClick={toggleFull}>
          {full ? <Minimize size={16} /> : <Maximize size={16} />}
        </button>
      </div>
    </div>
  );
}
