# @sidehop/node-red-sidehop

[Node-RED](https://nodered.org/) node for [Sidehop](https://sidehop.com/), one OpenAI-compatible API for 40+ open models such as DeepSeek, Kimi, GLM and Qwen. 17 of them are [uncensored](https://sidehop.com/uncensored-llm-api/), for security testing, research and fiction that standard models refuse.

## Install

In the Node-RED editor, open **Manage palette**, choose **Install** and search for `@sidehop/node-red-sidehop`. Or run this in your Node-RED user directory, usually `~/.node-red`:

```bash
npm install @sidehop/node-red-sidehop
```

It needs Node-RED 3 or newer and has no dependencies.

## Use

1. Create an API key at [sidehop.com/dashboard/settings/keys](https://sidehop.com/dashboard/settings/keys/). Sidehop is prepaid: you pay per token, at the prices on [sidehop.com/pricing](https://sidehop.com/pricing/).
2. Drag in a **sidehop chat** node, add an account with the key, and pick a model. The list is live, with the uncensored models in a group of their own.
3. Send a prompt in `msg.payload`. The answer comes back in `msg.payload`, and the full API reply in `msg.response`.

There is a ready flow under **Import > Examples > @sidehop/node-red-sidehop**.

### Conversations

Send a list of messages instead of a string:

```js
msg.payload = [
    { role: "user", content: "My sensor reads 41 °C. Is that high for a server room?" },
    { role: "assistant", content: "Yes, most rooms are kept below 27 °C." },
    { role: "user", content: "What should I check first?" }
];
return msg;
```

### Settings per message

Anything in `msg.sidehop` is added to the request and wins over the node's settings. This is also how you pass `tools`:

```js
msg.sidehop = { model: "glm-5.4-uncensored", temperature: 0.2 };
return msg;
```

### Options

| Option | What it does |
| --- | --- |
| JSON | Asks for JSON and gives you the parsed object |
| Zero data retention | Uses only providers that keep neither prompts nor answers. Some models cost more with it ([details](https://sidehop.com/docs/api/zero-data-retention/)) |
| Eco | 25% cheaper on the models that offer it, but a request may wait up to two minutes ([details](https://sidehop.com/docs/api/eco/)) |

### Errors

Rate limits, server errors and lost connections are tried again twice. After that, or on any other error, use a **catch** node. The API's error codes are in the [Sidehop docs](https://sidehop.com/docs/api/errors/).

## Development

```bash
npm install
npm test
SIDEHOP_API_KEY=... npm run test:live   # calls the real API
```

## License

MIT
