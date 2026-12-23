import { createInput, createLoop, createScreen, Vector2, clamp } from "@gse/runtime";

const screen = createScreen(document.querySelector("canvas")!, { width: 320, height: 320, pixelArt: true });
const input = createInput({
  left: ["ArrowLeft", "KeyA", "PadLeft"],
  right: ["ArrowRight", "KeyD", "PadRight"],
  up: ["ArrowUp", "KeyW", "PadUp"],
  down: ["ArrowDown", "KeyS", "PadDown"],
});

const SIZE = 24;
const SPEED = 140;
let player = new Vector2(148, 148);

const axis = (negative: boolean, positive: boolean) => Number(positive) - Number(negative);

createLoop({
  update(dt) {
    input.poll();
    const direction = new Vector2(
      axis(input.isDown("left"), input.isDown("right")),
      axis(input.isDown("up"), input.isDown("down")),
    ).normalize();
    const next = player.add(direction.scale(SPEED * dt));
    player = new Vector2(clamp(next.x, 0, screen.width - SIZE), clamp(next.y, 0, screen.height - SIZE));
    input.endUpdate();
  },
  render() {
    const { context } = screen;
    screen.clear("#1c1e2e");
    context.fillStyle = "#ffd166";
    context.fillRect(player.x, player.y, SIZE, SIZE);
    context.fillStyle = "#fff";
    context.font = "14px sans-serif";
    context.fillText("Move with arrows or WASD", 12, 22);
  },
}).start();
