/** A thin layer over Canvas2D. Use the context directly for anything else. */
export interface SpriteSheet { image: CanvasImageSource & { width: number; height: number }; frameWidth: number; frameHeight: number; }

export interface SpriteOptions {
  frame?: number;
  scale?: number;
  rotation?: number;
  flipX?: boolean;
  /** Point of the sprite placed at x,y, from 0 to 1. Default is the centre. */
  anchor?: [number, number];
  alpha?: number;
}

export function frameRect(sheet: SpriteSheet, frame: number) {
  const columns = Math.max(1, Math.floor(Number(sheet.image.width) / sheet.frameWidth));
  return {
    x: (frame % columns) * sheet.frameWidth,
    y: Math.floor(frame / columns) * sheet.frameHeight,
    width: sheet.frameWidth,
    height: sheet.frameHeight,
  };
}

export function drawSprite(
  context: CanvasRenderingContext2D,
  sheet: SpriteSheet,
  x: number,
  y: number,
  { frame = 0, scale = 1, rotation = 0, flipX = false, anchor = [0.5, 0.5], alpha = 1 }: SpriteOptions = {},
) {
  const source = frameRect(sheet, frame);
  const width = source.width * scale;
  const height = source.height * scale;
  context.save();
  context.globalAlpha *= alpha;
  context.translate(x, y);
  context.rotate(rotation);
  if (flipX) context.scale(-1, 1);
  context.drawImage(
    sheet.image, source.x, source.y, source.width, source.height,
    -width * anchor[0], -height * anchor[1], width, height,
  );
  context.restore();
}

export interface Camera { x: number; y: number; zoom?: number; }

/** Draws `scene` with the camera centred on its x,y. */
export function withCamera(
  context: CanvasRenderingContext2D,
  camera: Camera,
  view: { width: number; height: number },
  scene: () => void,
) {
  context.save();
  context.translate(view.width / 2, view.height / 2);
  context.scale(camera.zoom ?? 1, camera.zoom ?? 1);
  context.translate(-camera.x, -camera.y);
  try {
    scene();
  } finally {
    context.restore();
  }
}
