const canvas = document.querySelector('#board');
const ctx = canvas.getContext('2d');
const scoreEl = document.querySelector('#score');

const CELL = 24;
const COLS = canvas.width / CELL;
let snake, dir, nextDir, food, alive, timer, score;

function reset() {
  snake = [{ x: 8, y: 8 }, { x: 7, y: 8 }, { x: 6, y: 8 }];
  dir = { x: 1, y: 0 };
  nextDir = dir;
  score = 0;
  alive = true;
  scoreEl.textContent = '0';
  placeFood();
  draw();
  clearInterval(timer);
  timer = setInterval(step, 140);
}

function placeFood() {
  do {
    food = { x: Math.floor(Math.random() * COLS), y: Math.floor(Math.random() * COLS) };
  } while (snake.some((part) => part.x === food.x && part.y === food.y));
}

function step() {
  if (!alive) return;
  dir = nextDir;
  const head = { x: snake[0].x + dir.x, y: snake[0].y + dir.y };
  const hitWall = head.x < 0 || head.y < 0 || head.x >= COLS || head.y >= COLS;
  const hitSelf = snake.some((part) => part.x === head.x && part.y === head.y);
  if (hitWall || hitSelf) return gameOver();
  snake.unshift(head);
  if (head.x === food.x && head.y === food.y) {
    score += 1;
    scoreEl.textContent = String(score);
    localStorage.setItem('gc_snake_best', String(Math.max(score, Number(localStorage.getItem('gc_snake_best') || 0))));
    placeFood();
  } else {
    snake.pop();
  }
  draw();
}

function draw() {
  ctx.fillStyle = '#0a0f14';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#35d07f';
  for (const part of snake) ctx.fillRect(part.x * CELL + 2, part.y * CELL + 2, CELL - 4, CELL - 4);
  ctx.fillStyle = '#ff7b72';
  ctx.fillRect(food.x * CELL + 4, food.y * CELL + 4, CELL - 8, CELL - 8);
}

function gameOver() {
  alive = false;
  clearInterval(timer);
  ctx.fillStyle = 'rgba(0,0,0,0.6)';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#e6edf3';
  ctx.font = 'bold 44px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('Game over', canvas.width / 2, canvas.height / 2 - 10);
  ctx.font = '26px system-ui, sans-serif';
  ctx.fillText('Tap to play again', canvas.width / 2, canvas.height / 2 + 40);
}

function turn(x, y) {
  if (dir.x === -x && dir.y === -y) return;
  nextDir = { x, y };
}

for (const button of document.querySelectorAll('[data-dir]')) {
  button.onclick = () => {
    const map = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };
    const [x, y] = map[button.dataset.dir];
    turn(x, y);
  };
}

let start = null;
canvas.addEventListener('pointerdown', (event) => {
  if (!alive) return reset();
  start = { x: event.clientX, y: event.clientY };
});
canvas.addEventListener('pointerup', (event) => {
  if (!start) return;
  const dx = event.clientX - start.x;
  const dy = event.clientY - start.y;
  start = null;
  if (Math.abs(dx) < 20 && Math.abs(dy) < 20) return;
  if (Math.abs(dx) > Math.abs(dy)) turn(dx > 0 ? 1 : -1, 0);
  else turn(0, dy > 0 ? 1 : -1);
});

addEventListener('keydown', (event) => {
  if (event.key === 'ArrowLeft') turn(-1, 0);
  if (event.key === 'ArrowRight') turn(1, 0);
  if (event.key === 'ArrowUp') turn(0, -1);
  if (event.key === 'ArrowDown') turn(0, 1);
});

reset();
