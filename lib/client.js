"use strict";

const DEFAULT_BASE_URL = "https://api.sidehop.com/v1";
const RETRY_STATUS = new Set([409, 429, 500, 502, 503, 504]);
const MAX_RETRY_WAIT_MS = 30000;

class SidehopError extends Error {
    constructor(message, { status, code } = {}) {
        super(message);
        this.name = "SidehopError";
        if (status) { this.status = status; }
        if (code) { this.code = code; }
    }
}

function cleanBaseUrl(url) {
    return (url || DEFAULT_BASE_URL).trim().replace(/\/+$/, "");
}

function sleep(ms, signal) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(done, ms);
        function done() {
            signal.removeEventListener("abort", aborted);
            resolve();
        }
        function aborted() {
            clearTimeout(timer);
            reject(signal.reason);
        }
        if (signal.aborted) { return aborted(); }
        signal.addEventListener("abort", aborted, { once: true });
    });
}

// Retry-After is either a number of seconds or an HTTP date.
function retryWait(header, attempt) {
    if (header) {
        const seconds = Number(header);
        const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(header) - Date.now();
        if (ms >= 0) { return Math.min(ms, MAX_RETRY_WAIT_MS); }
    }
    return 500 * 2 ** attempt * (0.75 + Math.random() / 2);
}

async function readError(response) {
    const text = await response.text();
    let error;
    try { error = JSON.parse(text).error; } catch (_) { /* not JSON */ }
    const detail = (error && error.message) || text.slice(0, 200) || response.statusText;
    return new SidehopError(`Sidehop answered ${response.status}: ${detail}`, {
        status: response.status,
        code: error && error.code
    });
}

// One signal for the whole call: the caller's cancel plus the time limit.
async function withDeadline(timeoutMs, outer, work) {
    const controller = new AbortController();
    const cancel = () => controller.abort(outer.reason);
    if (outer) {
        if (outer.aborted) { cancel(); }
        outer.addEventListener("abort", cancel, { once: true });
    }
    const timer = setTimeout(() => {
        controller.abort(new SidehopError(`No answer from Sidehop within ${Math.round(timeoutMs / 1000)} seconds`, { code: "timeout" }));
    }, timeoutMs);
    try {
        return await work(controller.signal);
    } finally {
        clearTimeout(timer);
        if (outer) { outer.removeEventListener("abort", cancel); }
    }
}

async function chat({ apiKey, baseUrl, body, timeoutMs = 300000, retries = 2, signal }) {
    const url = `${cleanBaseUrl(baseUrl)}/chat/completions`;
    return withDeadline(timeoutMs, signal, async (deadline) => {
        for (let attempt = 0; ; attempt++) {
            let response;
            try {
                response = await fetch(url, {
                    method: "POST",
                    headers: { "Authorization": `Bearer ${apiKey}`, "Content-Type": "application/json" },
                    body: JSON.stringify(body),
                    signal: deadline
                });
            } catch (err) {
                if (deadline.aborted) { throw deadline.reason; }
                if (attempt >= retries) {
                    const cause = err.cause && (err.cause.code || err.cause.message);
                    throw new SidehopError(`Could not reach Sidehop: ${cause || err.message}`, { code: "network" });
                }
                await sleep(retryWait(null, attempt), deadline);
                continue;
            }
            if (response.ok) {
                try {
                    return await response.json();
                } catch (err) {
                    if (deadline.aborted) { throw deadline.reason; }
                    throw new SidehopError(`Sidehop sent an answer that isn't JSON: ${err.message}`);
                }
            }
            // An Eco request has already waited in line before it gets a 503.
            const ecoFull = response.status === 503 && body.service_tier === "eco";
            if (attempt >= retries || ecoFull || !RETRY_STATUS.has(response.status)) { throw await readError(response); }
            await response.arrayBuffer().catch(() => {});
            await sleep(retryWait(response.headers.get("retry-after"), attempt), deadline);
        }
    });
}

function isUncensored(model) {
    return /uncensored|abliterat|heretic/i.test(model.id) || model.owned_by === "Abliteration AI";
}

// The model list is public, so no key is sent.
async function listModels({ baseUrl, timeoutMs = 10000 } = {}) {
    return withDeadline(timeoutMs, null, async (deadline) => {
        const response = await fetch(`${cleanBaseUrl(baseUrl)}/models`, { signal: deadline });
        if (!response.ok) { throw await readError(response); }
        const { data } = await response.json();
        return data
            .filter((m) => !m.endpoint || m.endpoint === "/v1/chat/completions")
            .map((m) => ({
                id: m.id,
                uncensored: isUncensored(m),
                context: m.context_length,
                input: m.pricing && m.pricing.input,
                output: m.pricing && m.pricing.output,
                tools: Boolean(m.capabilities && m.capabilities.tool_calls)
            }));
    });
}

module.exports = { DEFAULT_BASE_URL, SidehopError, chat, listModels, isUncensored };
