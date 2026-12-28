"use strict";

const { DEFAULT_BASE_URL, chat, listModels } = require("../lib/client");

const MODEL_CACHE_MS = 10 * 60 * 1000;

function toMessages(payload) {
    if (Array.isArray(payload) && payload.length && payload.every((m) => m && typeof m === "object" && m.role)) {
        return payload.slice();
    }
    let content = payload;
    if (Buffer.isBuffer(payload)) {
        content = payload.toString("utf8");
    } else if (payload !== null && typeof payload === "object") {
        content = JSON.stringify(payload);
    } else if (payload !== undefined && payload !== null) {
        content = String(payload);
    }
    if (!content) { return []; }
    return [{ role: "user", content }];
}

function setNumber(body, key, value) {
    if (value === "" || value === undefined || value === null) { return; }
    const number = Number(value);
    if (!Number.isFinite(number)) { throw new Error(`${key} must be a number, not "${value}"`); }
    body[key] = number;
}

module.exports = function (RED) {
    function SidehopConfigNode(n) {
        RED.nodes.createNode(this, n);
        this.name = n.name;
        this.baseUrl = n.baseUrl || DEFAULT_BASE_URL;
        this.apiKey = (this.credentials && this.credentials.apiKey) || "";
    }
    RED.nodes.registerType("sidehop-config", SidehopConfigNode, {
        credentials: { apiKey: { type: "password" } }
    });

    function SidehopChatNode(n) {
        RED.nodes.createNode(this, n);
        const node = this;
        const account = RED.nodes.getNode(n.account);
        const running = new Set();

        function buildBody(msg) {
            const body = { model: n.model };
            setNumber(body, "temperature", n.temperature);
            setNumber(body, "max_tokens", n.maxTokens);
            if (n.reasoning) { body.reasoning_effort = n.reasoning; }
            if (n.json) { body.response_format = { type: "json_object" }; }
            if (n.zdr) { body.zdr = true; }
            if (n.eco) { body.service_tier = "eco"; }

            const messages = toMessages(msg.payload);
            if (!messages.length) { throw new Error("msg.payload is empty: send a prompt or a list of messages"); }
            if (n.system && messages[0].role !== "system") {
                messages.unshift({ role: "system", content: n.system });
            }
            body.messages = messages;

            if (msg.sidehop && typeof msg.sidehop === "object") { Object.assign(body, msg.sidehop); }
            // The answer goes out as one message, so streaming would only break it.
            delete body.stream;
            delete body.stream_options;
            if (!body.model) { throw new Error("No model chosen"); }
            return body;
        }

        node.on("input", async function (msg, send, done) {
            const controller = new AbortController();
            running.add(controller);
            try {
                if (!account || !account.apiKey) { throw new Error("No Sidehop API key set"); }
                const body = buildBody(msg);
                node.status({ fill: "blue", shape: "dot", text: body.model });

                const result = await chat({
                    apiKey: account.apiKey,
                    baseUrl: account.baseUrl,
                    timeoutMs: (Number(n.timeout) || 300) * 1000,
                    signal: controller.signal,
                    body
                });

                const choice = result.choices && result.choices[0];
                if (!choice || !choice.message) { throw new Error("Sidehop sent an answer with no message in it"); }
                let payload = choice.message.content || "";
                const wantsJson = body.response_format && /^json_/.test(body.response_format.type);
                if (wantsJson && choice.finish_reason !== "tool_calls") {
                    try {
                        payload = JSON.parse(payload);
                    } catch (_) {
                        throw new Error(choice.finish_reason === "length"
                            ? "The JSON answer was cut off: raise Max tokens"
                            : `The answer isn't valid JSON: ${payload.slice(0, 200)}`);
                    }
                }
                msg.payload = payload;
                msg.response = result;
                // Used up here, so that it doesn't leak into the next Sidehop node.
                delete msg.sidehop;

                const tokens = result.usage && result.usage.total_tokens;
                node.status({ fill: "green", shape: "dot", text: tokens ? `${tokens} tokens` : "done" });
                send(msg);
                done();
            } catch (err) {
                if (controller.signal.aborted) { return done(); }
                node.status({ fill: "red", shape: "ring", text: err.status ? `error ${err.status}` : "error" });
                done(err);
            } finally {
                running.delete(controller);
            }
        });

        node.on("close", function () {
            running.forEach((controller) => controller.abort());
            running.clear();
            node.status({});
        });
    }
    RED.nodes.registerType("sidehop-chat", SidehopChatNode);

    // Model list for the editor. Only the address of a deployed account node is
    // used, never one sent by the browser.
    const cache = new Map();
    RED.httpAdmin.get("/sidehop/models", RED.auth.needsPermission("sidehop.read"), async function (req, res) {
        const account = RED.nodes.getNode(req.query.account);
        const baseUrl = account && account.type === "sidehop-config" ? account.baseUrl : DEFAULT_BASE_URL;
        const hit = cache.get(baseUrl);
        if (hit && Date.now() - hit.at < MODEL_CACHE_MS) { return res.json(hit.models); }
        try {
            const models = await listModels({ baseUrl });
            cache.set(baseUrl, { at: Date.now(), models });
            res.json(models);
        } catch (err) {
            res.status(502).json({ error: err.message });
        }
    });
};
