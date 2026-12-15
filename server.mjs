import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { classify } from "./mock-ai.mjs";

// Дольше этого модель не ждём: затянувшийся ответ медленнее, чем ручной разбор.
const MODEL_TIMEOUT_MS = 300;
// Тема вне списка (например, "refund") — не готовый ответ, а повод разобрать заявку вручную.
const TOPICS = new Set(["delivery", "pricing", "other"]);
const MANUAL_REVIEW = { status: "manual_review", topic: null, draft: null };

const html = await readFile(new URL("./index.html", import.meta.url));

function json(response, status, body) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

// Ответ модели годится только целиком: тема из списка, черновик — строка не из одних пробелов.
// Что-то не так — бросаем исключение, чтобы один catch превратил любой сбой в ручной разбор.
function parseModelAnswer(raw) {
  const { topic, draft } = JSON.parse(raw);
  if (!TOPICS.has(topic)) throw new Error(`Unexpected topic: ${topic}`);
  if (typeof draft !== "string" || !draft.trim()) throw new Error("Draft is empty");
  return { topic, draft };
}

async function handleTriage(request, response) {
  // Пустой, отсутствующий или нестроковый text и битый JSON — ошибка ввода (400), а не сбой модели.
  let text;
  try {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    ({ text } = JSON.parse(Buffer.concat(chunks).toString("utf8")));
  } catch {
    text = undefined;
  }
  if (typeof text !== "string" || !text.trim()) {
    return json(response, 400, { status: "invalid_input" });
  }

  try {
    // signal обрывает ожидание имитатора ровно на MODEL_TIMEOUT_MS.
    // shortcut: лимит держится, только пока модель уважает signal; иначе нужен Promise.race с таймером.
    const raw = await classify(text, { signal: AbortSignal.timeout(MODEL_TIMEOUT_MS) });
    return json(response, 200, { status: "ready", ...parseModelAnswer(raw) });
  } catch {
    // Таймаут, ошибка модели или ответ не по формату: менеджер разберёт заявку сам.
    return json(response, 200, MANUAL_REVIEW);
  }
}

createServer(async (request, response) => {
  if (request.method === "GET" && request.url === "/") {
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    response.end(html);
    return;
  }
  if (request.method !== "POST" || request.url !== "/api/triage") {
    return json(response, 404, { status: "not_found" });
  }
  try {
    await handleTriage(request, response);
  } catch {
    json(response, 500, { status: "server_error" });
  }
}).listen(Number(process.env.PORT || 3000), "127.0.0.1");
