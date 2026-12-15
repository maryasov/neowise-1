// Тест поведения POST /api/triage, в первую очередь — при сбоях имитатора модели.
// Запуск: node --test. Зависимостей нет, достаточно Node 20+.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer as createNetServer } from "node:net";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const MANUAL_REVIEW = { status: "manual_review", topic: null, draft: null };
const FAILURES = ["[timeout]", "[error]", "[bad-json]", "[bad-topic]", "[empty-draft]"];
const INVALID_INPUT = [
  ["пустая строка", { text: "" }],
  ["только пробелы", { text: "   " }],
  ["нет поля text", {}],
  ["text — число", { text: 42 }],
  ["text — null", { text: null }],
  ["битый JSON", '{"text": '],
  ["JSON null", "null"],
];

let base;
let server;

// Порт по умолчанию 3000 может быть занят — берём свободный.
async function freePort() {
  const probe = createNetServer();
  await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

// Сервер поднимаем так же, как в README: node server.mjs. Ждём первый ответ.
test.before(async () => {
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, [fileURLToPath(new URL("server.mjs", import.meta.url))], {
    env: { ...process.env, PORT: String(port) },
    stdio: "ignore",
  });
  for (let attempt = 0; ; attempt++) {
    try {
      return await fetch(`${base}/`);
    } catch (error) {
      if (attempt > 100) throw error;
      await delay(50);
    }
  }
});

test.after(() => server.kill());

function triage(body) {
  return fetch(`${base}/api/triage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

for (const [text, topic] of [
  ["Как долго идёт доставка?", "delivery"],
  ["Какова цена?", "pricing"],
  ["Здравствуйте", "other"],
]) {
  test(`обычный текст (${topic}): 200 ready с темой и черновиком`, async () => {
    const response = await triage({ text });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      status: "ready",
      topic,
      draft: "Спасибо за обращение. Уточним детали заявки.",
    });
  });
}

for (const tag of FAILURES) {
  test(`имитатор ${tag}: 200 manual_review без темы и черновика`, async () => {
    const response = await triage({ text: `Срочно помогите ${tag}` });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), MANUAL_REVIEW);
  });
}

test("имитатор [timeout]: сервер не ждёт модель дольше 300 мс", async () => {
  const started = performance.now();
  const response = await triage({ text: "[timeout]" });
  await response.text();
  const elapsed = performance.now() - started;
  // Имитатор молчит 1200 мс. Запас втрое больше лимита, чтобы тест не падал на медленной машине.
  assert.ok(elapsed < 1000, `сервер ждал модель ${Math.round(elapsed)} мс`);
  assert.equal(response.status, 200);
});

for (const [name, body] of INVALID_INPUT) {
  test(`${name}: 400 invalid_input`, async () => {
    const response = await triage(body);
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { status: "invalid_input" });
  });
}
