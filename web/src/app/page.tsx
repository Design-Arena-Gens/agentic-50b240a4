"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import { getDailyContent, type DailyContent } from "@/lib/daily";

const RENDER_DURATION_MS = 6000;
const FRAME_RATE = 30;
const CANVAS_WIDTH = 1920;
const CANVAS_HEIGHT = 1080;

type GenerationState = "idle" | "rendering" | "finalizing" | "ready" | "error";

interface AudioNodes {
  ctx: AudioContext;
  sources: AudioScheduledSourceNode[];
  gainNodes: GainNode[];
}

export default function Home() {
  const content = useMemo<DailyContent>(() => getDailyContent(), []);
  const [status, setStatus] = useState<GenerationState>("idle");
  const [message, setMessage] = useState<string>("Tryck på “Skapa dagens video” för att generera.");
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [mimeType, setMimeType] = useState<string>("video/webm");
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const animationRef = useRef<number | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioRef = useRef<AudioNodes | null>(null);

  const clearPrevious = useCallback(() => {
    if (animationRef.current !== null) {
      cancelAnimationFrame(animationRef.current);
      animationRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (audioRef.current) {
      audioRef.current.sources.forEach((source) => {
        try {
          source.stop();
        } catch {
          // no-op
        }
      });
      audioRef.current.gainNodes.forEach((gain) => gain.disconnect());
      audioRef.current.ctx.close().catch(() => {
        // ignore close failures
      });
      audioRef.current = null;
    }
    if (recorderRef.current) {
      if (recorderRef.current.state !== "inactive") {
        recorderRef.current.stop();
      }
      recorderRef.current = null;
    }
  }, []);

  const drawFrame = useCallback(
    (ctx: CanvasRenderingContext2D, palette: DailyContent["palette"], t: number) => {
      const width = ctx.canvas.width;
      const height = ctx.canvas.height;

    const eased = 1 - Math.pow(1 - t, 3);
    const gradient = ctx.createLinearGradient(0, 0, 0, height);
    gradient.addColorStop(0, palette.morning);
    gradient.addColorStop(0.45 + 0.2 * eased, palette.horizon);
    gradient.addColorStop(1, "#2a3b51");
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, width, height);

    const sunY = height * (0.75 - 0.45 * eased);
    const sunRadius = width * 0.12;
    const sunGradient = ctx.createRadialGradient(
      width * 0.5,
      sunY,
      sunRadius * 0.1,
      width * 0.5,
      sunY,
      sunRadius,
    );
    sunGradient.addColorStop(0, palette.accent);
    sunGradient.addColorStop(1, "rgba(255, 217, 119, 0)");
    ctx.fillStyle = sunGradient;
    ctx.beginPath();
    ctx.arc(width * 0.5, sunY, sunRadius, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = palette.mist;
    ctx.globalAlpha = 0.35;
    const mistLayers = 4;
    for (let i = 0; i < mistLayers; i++) {
      const layerT = (t + i * 0.18) % 1;
      const mistHeight = height * 0.16;
      const offset = Math.sin(layerT * Math.PI * 2 + i) * width * 0.08;
      ctx.save();
      ctx.translate(offset, height * (0.55 + i * 0.08));
      ctx.beginPath();
      const radius = 30;
      ctx.moveTo(-width * 0.1 + radius, 0);
      ctx.lineTo(width * 1.1 - radius, 0);
      ctx.quadraticCurveTo(width * 1.1, 0, width * 1.1, radius);
      ctx.lineTo(width * 1.1, mistHeight - radius);
      ctx.quadraticCurveTo(width * 1.1, mistHeight, width * 1.1 - radius, mistHeight);
      ctx.lineTo(-width * 0.1 + radius, mistHeight);
      ctx.quadraticCurveTo(-width * 0.1, mistHeight, -width * 0.1, mistHeight - radius);
      ctx.lineTo(-width * 0.1, radius);
      ctx.quadraticCurveTo(-width * 0.1, 0, -width * 0.1 + radius, 0);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
    ctx.globalAlpha = 1;

    ctx.save();
    ctx.globalAlpha = 0.08;
    ctx.fillStyle = "#ffffff";
    for (let i = 0; i < 30; i++) {
      const rippleT = ((t + i * 0.03) % 1) * Math.PI;
      const x = width * 0.5 + Math.sin(rippleT * 2 + i) * width * 0.25;
      const y = height * 0.72 + Math.cos(rippleT * 1.5 + i * 0.5) * 30;
      const rippleWidth = width * 0.3 * (1 - Math.abs(Math.sin(rippleT)));
      ctx.beginPath();
      ctx.ellipse(x, y, rippleWidth, 8, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    ctx.fillStyle = "#ffffff";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.shadowColor = "rgba(0,0,0,0.2)";
    ctx.shadowBlur = 20;
    ctx.font = "700 160px 'Geist', 'Helvetica Neue', Helvetica, Arial, sans-serif";
    ctx.fillText("TACKSAMHET", width / 2, height / 2);
    ctx.shadowBlur = 0;

    ctx.font = "400 48px 'Geist', 'Helvetica Neue', Helvetica, Arial, sans-serif";
    ctx.fillStyle = "rgba(255,255,255,0.75)";
    ctx.fillText(content.mantra, width / 2, height * 0.62);
    },
    [content.mantra],
  );

  const generateVideo = useCallback(async () => {
    setStatus("rendering");
    setMessage("Renderar bild och ljud...");
    setVideoUrl((prev) => {
      if (prev) {
        URL.revokeObjectURL(prev);
      }
      return null;
    });
    clearPrevious();

    if (typeof window === "undefined") {
      setStatus("error");
      setMessage("Video kan bara skapas i webbläsaren.");
      return;
    }
    if (!("MediaRecorder" in window)) {
      setStatus("error");
      setMessage("MediaRecorder stöds inte i den här webbläsaren.");
      return;
    }
    const canvas = canvasRef.current;
    if (!canvas) {
      setStatus("error");
      setMessage("Kunde inte hitta canvas-komponenten.");
      return;
    }

    const ctx = canvas.getContext("2d");
    if (!ctx) {
      setStatus("error");
      setMessage("Kunde inte skapa rit-yta.");
      return;
    }

    const stream = canvas.captureStream(FRAME_RATE);
    streamRef.current = stream;

    let audioCtx: AudioContext | null = null;
    try {
      const AudioContextCtor =
        window.AudioContext || (window as unknown as { webkitAudioContext?: AudioContext }).webkitAudioContext;
      if (!AudioContextCtor) {
        throw new Error("AudioContext saknas");
      }
      audioCtx = new AudioContextCtor();
      await audioCtx.resume();
    } catch (error) {
      setStatus("error");
      setMessage("Kunde inte initiera ljud: " + (error instanceof Error ? error.message : "okänt fel"));
      clearPrevious();
      return;
    }

    const destination = audioCtx.createMediaStreamDestination();
    const primaryGain = audioCtx.createGain();
    primaryGain.gain.value = 0.18;
    primaryGain.connect(destination);

    const noiseGain = audioCtx.createGain();
    noiseGain.gain.value = 0.14;
    noiseGain.connect(primaryGain);

    const noiseBuffer = audioCtx.createBuffer(1, audioCtx.sampleRate * (RENDER_DURATION_MS / 1000), audioCtx.sampleRate);
    const noiseData = noiseBuffer.getChannelData(0);
    let lastOut = 0;
    for (let i = 0; i < noiseData.length; i++) {
      const white = Math.random() * 2 - 1;
      lastOut = (lastOut + 0.02 * white) / 1.02;
      noiseData[i] = lastOut * 0.5;
    }
    const noiseSource = audioCtx.createBufferSource();
    noiseSource.buffer = noiseBuffer;
    noiseSource.loop = false;
    noiseSource.connect(noiseGain);

    const padOsc = audioCtx.createOscillator();
    padOsc.type = "sine";
    padOsc.frequency.value = 432;
    const padGain = audioCtx.createGain();
    padGain.gain.setValueAtTime(0.0001, audioCtx.currentTime);
    padGain.gain.exponentialRampToValueAtTime(0.05, audioCtx.currentTime + 0.6);
    padGain.gain.exponentialRampToValueAtTime(0.005, audioCtx.currentTime + RENDER_DURATION_MS / 1000);
    padOsc.connect(padGain);
    padGain.connect(primaryGain);

    noiseSource.start(audioCtx.currentTime);
    padOsc.start(audioCtx.currentTime);
    noiseSource.stop(audioCtx.currentTime + RENDER_DURATION_MS / 1000);
    padOsc.stop(audioCtx.currentTime + RENDER_DURATION_MS / 1000);

    audioRef.current = {
      ctx: audioCtx,
      sources: [noiseSource, padOsc],
      gainNodes: [primaryGain, noiseGain, padGain],
    };

    destination.stream.getAudioTracks().forEach((track) => stream.addTrack(track));

    const candidateMimeTypes = [
      "video/webm;codecs=vp9,opus",
      "video/webm;codecs=vp8,opus",
      "video/webm",
      "video/mp4",
    ];
    const supportedMime = candidateMimeTypes.find((candidate) =>
      MediaRecorder.isTypeSupported(candidate),
    );
    if (!supportedMime) {
      setStatus("error");
      setMessage("Hittade inget kompatibelt videoformat.");
      clearPrevious();
      return;
    }
    setMimeType(supportedMime);

    const recorder = new MediaRecorder(stream, { mimeType: supportedMime });
    recorderRef.current = recorder;
    const chunks: BlobPart[] = [];

    recorder.ondataavailable = (event) => {
      if (event.data.size > 0) {
        chunks.push(event.data);
      }
    };

    recorder.onstop = () => {
      setStatus("finalizing");
      setMessage("Avslutar och förbereder nedladdning...");
      const blob = new Blob(chunks, { type: supportedMime });
      const url = URL.createObjectURL(blob);
      setVideoUrl(url);
      setStatus("ready");
      setMessage("Klart! Ladda ned och publicera när du är redo.");
      clearPrevious();
    };

    recorder.onerror = () => {
      setStatus("error");
      setMessage("Något gick fel under inspelningen.");
      clearPrevious();
    };

    recorder.start();

    const start = performance.now();
    const step = (now: number) => {
      const elapsed = now - start;
      const t = Math.min(elapsed / RENDER_DURATION_MS, 1);
      drawFrame(ctx, content.palette, t);

      if (elapsed < RENDER_DURATION_MS) {
        animationRef.current = requestAnimationFrame(step);
      } else if (recorder.state === "recording") {
        setStatus("finalizing");
        setMessage("Sparar videon...");
        recorder.stop();
      }
    };

    animationRef.current = requestAnimationFrame(step);
  }, [clearPrevious, content.palette, drawFrame]);

  const downloadFilename = useMemo(() => {
    const base = `tacksamhetsstund-${content.isoDate}`;
    if (mimeType.includes("mp4")) {
      return `${base}.mp4`;
    }
    return `${base}.webm`;
  }, [content.isoDate, mimeType]);

  return (
    <div className="flex min-h-screen w-full flex-col items-center bg-gradient-to-b from-slate-900 via-slate-900 to-slate-950 text-slate-100">
      <main className="flex w-full max-w-5xl flex-1 flex-col gap-10 px-6 pb-16 pt-12 sm:px-12">
        <section className="rounded-3xl border border-white/10 bg-white/5 p-8 backdrop-blur-lg">
          <header className="flex flex-col gap-6 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="text-sm uppercase tracking-[0.35em] text-white/60">
                Automatisk tacksamhetsstudio
              </p>
              <h1 className="mt-3 text-4xl font-semibold text-white sm:text-5xl">
                {content.title}
              </h1>
              <p className="mt-2 max-w-xl text-lg text-white/70">{content.mantra}</p>
            </div>
            <div className="flex flex-col items-start gap-2 rounded-2xl bg-white/10 px-5 py-4 text-sm text-white/80">
              <span className="text-xs uppercase tracking-wide text-white/50">
                Dagens ramverk
              </span>
              <span>Format: {content.orientation}</span>
              <span>Ljud: {content.ambientLabel}</span>
              <span>Hashtags: {content.hashtags.join(", ")}</span>
            </div>
          </header>
          <div className="mt-8 flex flex-col gap-8 lg:flex-row">
            <div className="flex-1">
              <div className="relative flex aspect-video w-full items-center justify-center overflow-hidden rounded-3xl border border-white/10 bg-slate-950/60 shadow-[0_30px_80px_-40px_rgba(15,23,42,1)]">
                <canvas
                  ref={canvasRef}
                  width={CANVAS_WIDTH}
                  height={CANVAS_HEIGHT}
                  className="pointer-events-none h-full w-full"
                />
                <div className="pointer-events-none absolute inset-0 bg-gradient-to-br from-white/5 to-transparent" />
              </div>
              <div className="mt-6 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                <button
                  onClick={generateVideo}
                  disabled={status === "rendering" || status === "finalizing"}
                  className="inline-flex items-center justify-center rounded-full bg-emerald-400 px-6 py-3 text-base font-semibold text-emerald-950 transition hover:bg-emerald-300 disabled:cursor-not-allowed disabled:bg-emerald-700/40 disabled:text-emerald-100/60"
                >
                  {status === "rendering" || status === "finalizing" ? "Skapar…" : "Skapa dagens video"}
                </button>
                {videoUrl && (
                  <a
                    href={videoUrl}
                    download={downloadFilename}
                    className="inline-flex items-center justify-center rounded-full border border-white/20 px-6 py-3 text-base font-semibold text-white transition hover:border-white hover:text-emerald-200"
                  >
                    Ladda ned ({downloadFilename})
                  </a>
                )}
              </div>
              <p className="mt-2 text-sm text-white/60">{message}</p>
              {videoUrl && (
                <video
                  key={videoUrl}
                  className="mt-6 w-full rounded-2xl border border-white/10"
                  controls
                  preload="metadata"
                  src={videoUrl}
                >
                  Din webbläsare kan inte spela upp videon.
                </video>
              )}
            </div>
            <aside className="flex w-full max-w-lg flex-col gap-4 rounded-3xl border border-white/10 bg-slate-950/60 p-6 text-sm text-white/70">
              <h2 className="text-lg font-semibold text-white">Publiceringskit</h2>
              <div>
                <p className="text-xs uppercase tracking-wide text-white/40">Titel</p>
                <p className="mt-1 rounded-2xl bg-white/5 p-3 font-medium text-white">{content.title}</p>
              </div>
              <div>
                <p className="text-xs uppercase tracking-wide text-white/40">Beskrivning</p>
                <textarea
                  readOnly
                  value={content.description}
                  className="mt-1 h-48 w-full resize-none rounded-2xl bg-white/5 p-3 font-medium text-white/80"
                />
              </div>
              <div>
                <p className="text-xs uppercase tracking-wide text-white/40">Checklista</p>
                <ul className="mt-2 space-y-2 text-white/70">
                  <li>✅ Video: 6 sekunder, {content.orientation}</li>
                  <li>✅ Texten “TACKSAMHET” i centrum</li>
                  <li>✅ Lugn bakgrundston: {content.ambientLabel}</li>
                  <li>✅ Ladda upp till YouTube med titeln ovan</li>
                  <li>✅ Publicera runt samma tid varje dag</li>
                </ul>
              </div>
            </aside>
          </div>
        </section>
        <section className="rounded-3xl border border-white/10 bg-white/5 p-8 backdrop-blur-lg">
          <h2 className="text-2xl font-semibold text-white">Så här fungerar dagens generering</h2>
          <div className="mt-4 grid gap-6 md:grid-cols-3">
            <div className="rounded-2xl border border-white/10 bg-white/5 p-5">
              <p className="text-xs uppercase tracking-wide text-white/50">1. Manus & känsla</p>
              <p className="mt-3 text-sm text-white/80">
                Ett datumstyrt frö väljer mantra, scenkänsla och färgpalett kring tacksamhet. Samma datum ger alltid samma grund.
              </p>
            </div>
            <div className="rounded-2xl border border-white/10 bg-white/5 p-5">
              <p className="text-xs uppercase tracking-wide text-white/50">2. Visuellt andetag</p>
              <p className="mt-3 text-sm text-white/80">
                Canvas-animera soluppgång, dimma och mjuka vattenreflektioner på 6 sekunder. “TACKSAMHET” hålls tydligt i centrum.
              </p>
            </div>
            <div className="rounded-2xl border border-white/10 bg-white/5 p-5">
              <p className="text-xs uppercase tracking-wide text-white/50">3. Lugn klangbild</p>
              <p className="mt-3 text-sm text-white/80">
                Ambient brus och lågmäld ton vävs ihop till ett stilla ljudspår utan ord, varumärken eller symboler.
              </p>
            </div>
          </div>
        </section>
      </main>
      <footer className="w-full border-t border-white/10 bg-black/20 py-6 text-center text-xs text-white/40">
        Daglig tacksamhetsautomation • {content.isoDate}
      </footer>
    </div>
  );
}
