"use strict";

const { test, before, after, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const helper = require("node-red-node-test-helper");
const sidehop = require("../nodes/sidehop.js");
const { isUncensored } = require("../lib/client");

helper.init(require.resolve("node-red"));

const MODELS = [
    { id: "glm-5.3", owned_by: "Z.ai", context_length: 1048576, endpoint: "/v1/chat/completions", pricing: { input: 0.47, output: 1.57 }, capabilities: { tool_calls: true } },
    { id: "venice-uncensored-1.2", owned_by: "Venice", endpoint: "/v1/chat/completions", capabilities: { tool_calls: false } },
    { id: "clef-2", owned_by: "Cloudflare", endpoint: "/v1/decisions" }
];

let api, baseUrl, requests, answers;

function reply(content, extra = {}) {
    return {
        status: 200,
        body: {
            id: "x", model: "glm-5.3",
            choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop", ...extra }],
            usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 }
        }
    };
}

before(async () => {
    api = http.createServer((req, res) => {
        let raw = "";
        req.on("data", (c) => { raw += c; });
        req.on("end", () => {
            if (req.url === "/v1/models") { return res.end(JSON.stringify({ data: MODELS })); }
            requests.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(raw) });
            const answer = answers.length > 1 ? answers.shift() : answers[0];
            if (answer === "hang") { return; }
            if (answer === "drop") { return req.socket.destroy(); }
            res.writeHead(answer.status, { "content-type": "application/json", ...answer.headers });
            res.end(typeof answer.body === "string" ? answer.body : JSON.stringify(answer.body));
        });
    });
    await new Promise((resolve) => api.listen(0, "127.0.0.1", resolve));
    baseUrl = `http://127.0.0.1:${api.address().port}/v1`;
});
after(() => { api.closeAllConnections(); api.close(); });

beforeEach(async () => {
    requests = [];
    answers = [reply("Hello")];
    await new Promise((resolve) => helper.startServer(resolve));
});
afterEach(async () => {
    await helper.unload();
    await new Promise((resolve) => helper.stopServer(resolve));
});

async function load(settings = {}, { apiKey = "sk-test", account = {} } = {}) {
    const flow = [
        { id: "f", type: "tab" },
        { id: "acc", type: "sidehop-config", baseUrl, ...account },
        { id: "chat", z: "f", type: "sidehop-chat", account: "acc", model: "glm-5.3", wires: [["out"]], ...settings },
        { id: "out", z: "f", type: "helper" },
        { id: "catcher", z: "f", type: "catch", scope: null, wires: [["caught"]] },
        { id: "caught", z: "f", type: "helper" }
    ];
    await helper.load([require("@node-red/nodes/core/common/25-catch.js"), sidehop], flow, { acc: { apiKey } });
}

// Resolves with the answer message, or with the message a Catch node gets.
function run(msg) {
    return new Promise((resolve) => {
        helper.getNode("out").once("input", (m) => resolve({ msg: m }));
        helper.getNode("caught").once("input", (m) => resolve({ error: m.error.message }));
        helper.getNode("chat").receive(msg);
    });
}

test("sends a prompt and passes on the answer", async () => {
    await load({ system: "Be brief", temperature: "0.5", maxTokens: "50" });
    const { msg } = await run({ payload: "Hi", topic: "kept" });
    assert.equal(msg.payload, "Hello");
    assert.equal(msg.topic, "kept");
    assert.equal(msg.response.usage.total_tokens, 7);
    assert.equal(requests[0].url, "/v1/chat/completions");
    assert.equal(requests[0].auth, "Bearer sk-test");
    assert.deepEqual(requests[0].body, {
        model: "glm-5.3", temperature: 0.5, max_tokens: 50,
        messages: [{ role: "system", content: "Be brief" }, { role: "user", content: "Hi" }]
    });
});

test("leaves unset options out of the request", async () => {
    await load({ temperature: "", maxTokens: "" });
    await run({ payload: "Hi" });
    assert.deepEqual(Object.keys(requests[0].body).sort(), ["messages", "model"]);
});

test("keeps a temperature of 0", async () => {
    await load({ temperature: "0" });
    await run({ payload: "Hi" });
    assert.equal(requests[0].body.temperature, 0);
});

test("takes a list of messages and keeps its own system message", async () => {
    await load({ system: "Node's" });
    const messages = [{ role: "system", content: "Flow's" }, { role: "user", content: "Hi" }];
    await run({ payload: messages });
    assert.deepEqual(requests[0].body.messages, messages);
});

test("sends other payloads as text", async () => {
    await load();
    await run({ payload: { temp: 21 } });
    await run({ payload: 42 });
    await run({ payload: Buffer.from("raw") });
    assert.deepEqual(requests.map((r) => r.body.messages[0].content), ['{"temp":21}', "42", "raw"]);
});

test("msg.sidehop overrides the settings, is used once and can't turn on streaming", async () => {
    await load({ temperature: "1" });
    const tools = [{ type: "function", function: { name: "f", parameters: {} } }];
    const { msg } = await run({ payload: "Hi", sidehop: { model: "other", temperature: 0.1, tools, stream: true } });
    assert.equal(requests[0].body.model, "other");
    assert.equal(requests[0].body.temperature, 0.1);
    assert.deepEqual(requests[0].body.tools, tools);
    assert.equal("stream" in requests[0].body, false);
    assert.equal("sidehop" in msg, false);
});

test("sends the zero data retention, Eco and reasoning settings", async () => {
    await load({ zdr: true, eco: true, reasoning: "none" });
    await run({ payload: "Hi" });
    const { zdr, service_tier, reasoning_effort } = requests[0].body;
    assert.deepEqual({ zdr, service_tier, reasoning_effort }, { zdr: true, service_tier: "eco", reasoning_effort: "none" });
});

test("parses JSON answers", async () => {
    await load({ json: true });
    answers = [reply('{"ok":true}')];
    const { msg } = await run({ payload: "Hi" });
    assert.deepEqual(msg.payload, { ok: true });
    assert.deepEqual(requests[0].body.response_format, { type: "json_object" });
});

test("says when a JSON answer is cut off", async () => {
    await load({ json: true });
    answers = [reply('{"ok":', { finish_reason: "length" })];
    assert.match((await run({ payload: "Hi" })).error, /cut off/);
});

test("passes on tool calls", async () => {
    await load({ json: true });
    const tool_calls = [{ id: "1", type: "function", function: { name: "f", arguments: "{}" } }];
    answers = [reply(null, { message: { role: "assistant", content: null, tool_calls }, finish_reason: "tool_calls" })];
    const { msg } = await run({ payload: "Hi" });
    assert.equal(msg.payload, "");
    assert.deepEqual(msg.response.choices[0].message.tool_calls, tool_calls);
});

test("retries rate limits, server errors and dropped connections", async () => {
    await load();
    answers = [{ status: 429, headers: { "retry-after": "0" }, body: {} }, "drop", reply("Third time")];
    assert.equal((await run({ payload: "Hi" })).msg.payload, "Third time");
    assert.equal(requests.length, 3);
});

test("doesn't wait in the Eco line again when it's full", async () => {
    await load({ eco: true });
    answers = [{ status: 503, body: { error: { message: "Eco has no room for this model right now." } } }];
    assert.match((await run({ payload: "Hi" })).error, /Eco has no room/);
    assert.equal(requests.length, 1);
});

test("doesn't retry a wrong key and never shows it", async () => {
    await load({}, { apiKey: "sk-secret" });
    answers = [{ status: 401, body: { error: { message: "Incorrect API key", code: "bad" } } }];
    const { error } = await run({ payload: "Hi" });
    assert.match(error, /Sidehop answered 401: Incorrect API key/);
    assert.doesNotMatch(error, /sk-secret/);
    assert.equal(requests.length, 1);
});

test("reports missing key, empty payload and unreachable API", async () => {
    await load({}, { apiKey: "" });
    assert.match((await run({ payload: "Hi" })).error, /No Sidehop API key/);
    await helper.unload();
    await load();
    assert.match((await run({ payload: "" })).error, /empty/);
    assert.equal(requests.length, 0);
    await helper.unload();
    await load({}, { account: { baseUrl: "http://127.0.0.1:1/v1" } });
    assert.match((await run({ payload: "Hi" })).error, /Could not reach Sidehop/);
});

test("gives up after the timeout", async () => {
    await load({ timeout: "0.2" });
    answers = ["hang"];
    assert.match((await run({ payload: "Hi" })).error, /No answer from Sidehop/);
});

test("cancels running requests when the flow stops", async () => {
    await load();
    answers = ["hang"];
    let caught = false;
    run({ payload: "Hi" }).then(() => { caught = true; });
    while (!requests.length) { await new Promise((r) => setTimeout(r, 10)); }
    const started = Date.now();
    await helper.unload();
    assert.ok(Date.now() - started < 2000);
    assert.equal(caught, false);
});

test("lists chat models for the editor and marks the uncensored ones", async () => {
    await load();
    const res = await helper.request().get("/sidehop/models?account=acc").expect(200);
    assert.deepEqual(res.body.map((m) => [m.id, m.uncensored]), [["glm-5.3", false], ["venice-uncensored-1.2", true]]);
});

test("knows uncensored models whose name doesn't say so", () => {
    assert.ok(isUncensored({ id: "arlen-1", owned_by: "Abliteration AI" }));
    assert.ok(isUncensored({ id: "glm-4.7-flash-heretic", owned_by: "Z.ai" }));
    assert.ok(isUncensored({ id: "kimi-k3.1-pro-abliterated", owned_by: "Moonshot AI" }));
    assert.ok(!isUncensored({ id: "kimi-k3.1-pro", owned_by: "Moonshot AI" }));
});
