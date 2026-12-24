/** Camera and microphone. Needs the "camera" or "microphone" capability in the manifest. */
export class MediaError extends Error {
  reason: "unavailable" | "denied" | "no-device" | "busy" | "failed";
  constructor(reason: MediaError["reason"], message: string) {
    super(message);
    this.name = "MediaError";
    this.reason = reason;
  }
}

const REASONS: Record<string, [MediaError["reason"], string]> = {
  NotAllowedError: ["denied", "permission was refused (check the manifest capability and system privacy settings)"],
  SecurityError: ["denied", "permission was refused"],
  NotFoundError: ["no-device", "no such device"],
  OverconstrainedError: ["no-device", "no device matches"],
  NotReadableError: ["busy", "the device is in use by another program"],
};

async function open(constraints: MediaStreamConstraints): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new MediaError("unavailable", "no camera or microphone access: is the capability in manifest.gse.json?");
  }
  try {
    return await navigator.mediaDevices.getUserMedia(constraints);
  } catch (error) {
    const [reason, message] = REASONS[(error as Error).name] ?? ["failed", (error as Error).message];
    throw new MediaError(reason, message);
  }
}

const stop = (stream: MediaStream) => stream.getTracks().forEach((track) => track.stop());

export interface CameraSettings {
  width?: number;
  height?: number;
  deviceId?: string;
}

export async function openCamera(settings: CameraSettings = {}) {
  const stream = await open({
    video: {
      width: { ideal: settings.width ?? 640 },
      height: { ideal: settings.height ?? 480 },
      ...(settings.deviceId && { deviceId: { exact: settings.deviceId } }),
    },
  });
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.srcObject = stream;
  try {
    await video.play();
  } catch (error) {
    stop(stream);
    throw new MediaError("failed", (error as Error).message);
  }
  return {
    video,
    stream,
    get width() { return video.videoWidth; },
    get height() { return video.videoHeight; },
    /** The current picture as a canvas, e.g. to use a player's face as a sprite. */
    snapshot(width = video.videoWidth, height = video.videoHeight, mirror = true) {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext("2d")!;
      if (mirror) context.setTransform(-1, 0, 0, 1, width, 0);
      context.drawImage(video, 0, 0, width, height);
      return canvas;
    },
    stop() {
      stop(stream);
      video.srcObject = null;
    },
  };
}

/** Loudness from 0 to 1, for voice or blow-into-the-mic controls. */
export function rms(samples: Float32Array): number {
  let sum = 0;
  for (const s of samples) sum += s * s;
  return samples.length ? Math.min(1, Math.sqrt(sum / samples.length)) : 0;
}

export async function openMicrophone(context?: AudioContext, deviceId?: string) {
  const stream = await open({ audio: deviceId ? { deviceId: { exact: deviceId } } : true });
  const audio = context ?? new AudioContext();
  if (audio.state === "suspended") await audio.resume();
  const source = audio.createMediaStreamSource(stream);
  const analyser = audio.createAnalyser();
  analyser.fftSize = 1024;
  // Not connected to the speakers, so it cannot feed back.
  source.connect(analyser);
  const samples = new Float32Array(analyser.fftSize);
  return {
    stream,
    level() {
      analyser.getFloatTimeDomainData(samples);
      return rms(samples);
    },
    stop() {
      stop(stream);
      source.disconnect();
      if (!context) void audio.close();
    },
  };
}

/** Cameras and microphones. Names appear only after access was granted once. */
export async function listDevices() {
  const all = (await navigator.mediaDevices?.enumerateDevices()) ?? [];
  const pick = (kind: MediaDeviceKind) =>
    all.filter((d) => d.kind === kind).map((d, i) => ({ id: d.deviceId, name: d.label || `${kind} ${i + 1}` }));
  return { cameras: pick("videoinput"), microphones: pick("audioinput") };
}
