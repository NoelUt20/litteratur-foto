// The live camera and turning a frame or a picked file into a JPEG.
import { LONG as LOOK, toGrey } from "./page.js";

const LONG = 2048, QUALITY = 0.75; // Google Docs keeps no more pixels than this; about 600 kB

export function createCamera(video) {
  let stream = null, track = null, starting = null;

  async function open() {
    stop();
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: "environment" }, width: { ideal: 4032 }, height: { ideal: 3024 } },
    });
    track = stream.getVideoTracks()[0];
    video.srcObject = stream;
    await video.play().catch(() => {});
    if (!video.videoWidth) await new Promise((r) => video.addEventListener("loadedmetadata", r, { once: true }));
  }
  function start() { return (starting ||= open().finally(() => { starting = null; })); }
  function stop() { stream?.getTracks().forEach((t) => t.stop()); stream = track = null; }
  const live = () => !!track && track.readyState === "live" && !track.muted && video.readyState >= 2 && !video.paused;

  const grab = () => draw(video, video.videoWidth, video.videoHeight);

  // Takes the sharpest of three frames, so a small shake doesn't cost a page.
  async function shoot() {
    if (starting) await starting.catch(() => {}); // tapped while the app was opening
    if (!live()) throw new Error("camera");
    let best = null;
    for (let i = 0; i < 3; i++) {
      if (i) await new Promise((r) => setTimeout(r, 50));
      const c = grab(), s = sharpness(c);
      if (!best || s > best.s) { if (best) best.c.width = 0; best = { c, s }; } else c.width = 0;
    }
    return best.c;
  }

  // The current picture, small and grey, for finding the page.
  const small = document.createElement("canvas"), sx = small.getContext("2d", { willReadFrequently: true });
  function look(source = video, w = video.videoWidth, h = video.videoHeight) {
    const k = LOOK / Math.max(w, h);
    if (small.width !== Math.round(w * k) || small.height !== Math.round(h * k)) { small.width = Math.round(w * k); small.height = Math.round(h * k); }
    sx.drawImage(source, 0, 0, small.width, small.height);
    return { g: toGrey(sx.getImageData(0, 0, small.width, small.height).data), w: small.width, h: small.height };
  }

  return {
    start, stop, live, shoot, grab, look,
    get torch() { return !!track?.getCapabilities?.().torch; },
    light: (on) => track.applyConstraints({ advanced: [{ torch: on }] }),
  };
}

function draw(source, w, h) {
  const s = Math.min(1, LONG / Math.max(w, h)), c = document.createElement("canvas");
  c.width = Math.round(w * s); c.height = Math.round(h * s);
  const x = c.getContext("2d");
  x.imageSmoothingQuality = "high";
  x.drawImage(source, 0, 0, c.width, c.height);
  return c;
}

function sharpness(c) {
  const n = Math.min(480, c.width, c.height);
  const d = c.getContext("2d").getImageData((c.width - n) >> 1, (c.height - n) >> 1, n, n).data;
  let sum = 0;
  for (let y = 1; y < n; y += 2) for (let x = 1; x < n; x++) {
    const i = (y * n + x) * 4 + 1, a = d[i] - d[i - 4], b = d[i] - d[i - n * 4];
    sum += a * a + b * b;
  }
  return sum;
}

export async function encode(c) {
  const blob = await new Promise((r) => c.toBlob(r, "image/jpeg", QUALITY));
  if (!blob) throw new Error("encode");
  const t = document.createElement("canvas"), k = 320 / Math.max(c.width, c.height);
  t.width = Math.round(c.width * k); t.height = Math.round(c.height * k);
  t.getContext("2d").drawImage(c, 0, 0, t.width, t.height);
  const out = { w: c.width, h: c.height, thumb: t.toDataURL("image/jpeg", 0.6), buffer: await blob.arrayBuffer() };
  c.width = 0; // gives the memory back at once on iOS
  return out;
}

// Re-encoding also drops the place where the photo was taken.
export async function fromFile(file) {
  const url = URL.createObjectURL(file), img = new Image();
  try {
    img.src = url;
    await img.decode();
    return await encode(draw(img, img.naturalWidth, img.naturalHeight));
  } finally { URL.revokeObjectURL(url); }
}
