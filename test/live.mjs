// Calls the real API. Needs SIDEHOP_API_KEY; costs well under a cent.
import { test } from "node:test";
import assert from "node:assert/strict";
import client from "../lib/client.js";

const { chat, listModels } = client;
const apiKey = process.env.SIDEHOP_API_KEY;
const skip = apiKey ? false : "SIDEHOP_API_KEY is not set";
const ask = (body) => chat({ apiKey, body: { model: "deepseek-v4.1-flash-1214-uncensored", max_tokens: 200, reasoning_effort: "none", ...body } });
const user = (content) => [{ role: "user", content }];

test("lists models, uncensored ones included", async () => {
    const models = await listModels();
    assert.ok(models.some((m) => m.uncensored) && models.some((m) => !m.uncensored));
    assert.ok(models.some((m) => m.id === "deepseek-v4.1-flash-1214-uncensored"), "the node's default model");
});

test("answers a prompt", { skip }, async () => {
    const r = await ask({ messages: user("Reply with the single word: hop") });
    assert.match(r.choices[0].message.content, /hop/i);
    assert.ok(r.usage.total_tokens > 0);
});

test("answers in JSON with zero data retention", { skip }, async () => {
    const r = await ask({ messages: user('Reply with this JSON object: {"ok": true}'), response_format: { type: "json_object" }, zdr: true });
    assert.deepEqual(JSON.parse(r.choices[0].message.content), { ok: true });
});

test("explains a wrong key", async () => {
    await assert.rejects(chat({ apiKey: "sk-sidehop-wrong", body: { model: "glm-5.3", messages: user("Hi") } }), { status: 401 });
});
