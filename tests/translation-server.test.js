const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { makePlugin, remoteItem } = require("./helpers/load-plugin.js");

async function startMockServer(handler) {
    const server = http.createServer((req, res) => {
        const chunks = [];
        req.on("data", (chunk) => chunks.push(chunk));
        req.on("end", () => {
            const raw = Buffer.concat(chunks).toString("utf8");
            let json = null;
            try { json = raw ? JSON.parse(raw) : null; } catch {}
            handler({ req, res, raw, json });
        });
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = server.address().port;
    return {
        url: `http://127.0.0.1:${port}`,
        port,
        close: () => new Promise((resolve) => server.close(resolve))
    };
}

function sendJson(res, status, payload) {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(payload));
}

function makeTempPdf(t, bytes = "%PDF-1.7 original sample") {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zotero-notes-server-"));
    const file = path.join(dir, "paper.pdf");
    fs.writeFileSync(file, bytes);
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    return file;
}

function serverSettings(plugin, overrides = {}) {
    return plugin.normalizeSettings({
        translationBackend: "server",
        translationServerSecretName: "MINIMAX_API_KEY",
        translationSource: "en",
        translationTarget: "zh",
        ...overrides
    });
}

test("translation settings expose the server backend fields and default to CLI", () => {
    const plugin = makePlugin();
    const tabs = plugin.settingsTabs();
    const translation = tabs.find((tab) => tab.id === "translation");
    const keys = translation.fields.map((field) => field.key);
    for (const key of [
        "translationBackend", "translationServerUrl", "translationServerEngine", "translationServerService",
        "translationServerModel", "translationServerReasoningEffort", "translationServerApiUrl", "translationServerSecretName", "pdf2zhPath"
    ]) assert.ok(keys.includes(key), `missing ${key}`);

    const defaults = plugin.normalizeSettings({});
    assert.equal(defaults.translationBackend, "cli");
    assert.equal(defaults.translationServerUrl, "http://127.0.0.1:8890");
    assert.equal(defaults.translationServerEngine, "pdf2zh_next");
    assert.equal(defaults.translationServerService, "minimax");
    assert.equal(defaults.translationServerModel, "DeepSeek-Flash");
    assert.equal(defaults.translationServerReasoningEffort, "");
    assert.equal(defaults.translationServerApiUrl, "https://api.minimax.cn/v1");
    assert.equal(defaults.translationServerSecretName, "MINIMAX_API_KEY");

    const server = plugin.normalizeSettings({
        translationBackend: "server",
        translationServerUrl: "  http://127.0.0.1:8890/// ",
        translationServerSecretName: "MY_KEY"
    });
    assert.equal(server.translationBackend, "server");
    assert.equal(server.translationServerUrl, "http://127.0.0.1:8890");
    assert.equal(server.translationServerSecretName, "MY_KEY");
    assert.equal(plugin.normalizeSettings({ translationBackend: "unknown" }).translationBackend, "cli");
    assert.equal(plugin.normalizeSettings({ translationServerSecretName: "not a name" }).translationServerSecretName, "");
    assert.equal(plugin.normalizeSettings({ translationServerSecretName: "" }).translationServerSecretName, "");
    assert.equal(plugin.normalizeSettings({ translationServerReasoningEffort: " HIGH " }).translationServerReasoningEffort, "high");
    assert.equal(plugin.normalizeSettings({ translationServerReasoningEffort: "xhigh" }).translationServerReasoningEffort, "xhigh");
    assert.equal(plugin.normalizeSettings({ translationServerReasoningEffort: "bad value!" }).translationServerReasoningEffort, "");
    assert.equal(plugin.normalizeSettings({ translationServerReasoningEffort: "banana" }).translationServerReasoningEffort, "");
    assert.equal(plugin.normalizeSettings({ translationServerReasoningEffort: "high-risk" }).translationServerReasoningEffort, "");
    assert.equal(plugin.normalizeSettings({ translationServerReasoningEffort: "minimal" }).translationServerReasoningEffort, "");
    assert.equal(plugin.normalizeSettings({ translationServerReasoningEffort: "medium" }).translationServerReasoningEffort, "medium");
    assert.equal(plugin.normalizeSettings({ translationServerReasoningEffort: "max" }).translationServerReasoningEffort, "max");
    assert.equal(plugin.normalizeSettings({ translationServerReasoningEffort: "" }).translationServerReasoningEffort, "");
    const extraPlugin = makePlugin();
    assert.equal("openai_compatible_reasoning_effort" in extraPlugin.pdf2zhServerExtraData("banana"), false);
    assert.equal("openai_compatible_reasoning_effort" in extraPlugin.pdf2zhServerExtraData("high-risk"), false);
    assert.equal(extraPlugin.pdf2zhServerExtraData(" MAX ").openai_compatible_reasoning_effort, "max");
});

test("runPdf2zhServer runs the full async flow against a mock 8890 server", async (t) => {
    const pdfPath = makeTempPdf(t);
    const secretValue = "test-secret-value-never-saved";
    const requests = [];
    let taskPolls = 0;
    const mock = await startMockServer(({ req, res, json }) => {
        requests.push({ method: req.method, url: req.url, headers: req.headers, json });
        if (req.method === "GET" && req.url === "/health") {
            return sendJson(res, 200, { status: "ok", engines: ["pdf2zh", "pdf2zh_next"], version: "4.3.5" });
        }
        if (req.method === "POST" && req.url === "/translate") {
            return sendJson(res, 200, { status: "accepted", taskId: "TASK-OK" });
        }
        if (req.method === "GET" && req.url === "/api/tasks") {
            taskPolls++;
            const task = taskPolls === 1
                ? { taskId: "TASK-OK", status: "排队中", progress: 0, active: true, finished: false, message: "排队等待中（队列第 1 位）...", queuePosition: 1 }
                : taskPolls === 2
                    ? { taskId: "TASK-OK", status: "running", progress: 42, active: true, finished: false, message: "translate 42/100" }
                    : { taskId: "TASK-OK", status: "完成", progress: 100, active: false, finished: true, message: "成功生成 2 个文件", fileList: ["paper.no_watermark.zh-CN.mono.pdf", "paper.zh-CN.LR_dual.pdf"] };
            return sendJson(res, 200, { status: "ok", tasks: [task] });
        }
        if (req.method === "GET" && req.url.startsWith("/translatedFile/")) {
            const name = decodeURIComponent(req.url.slice("/translatedFile/".length));
            if (name === "paper.no_watermark.zh-CN.mono.pdf") {
                res.writeHead(200, { "content-type": "application/pdf" });
                res.end(Buffer.from("%PDF-1.7 translated mono"));
                return;
            }
            return sendJson(res, 404, { status: "error", message: `File not found: ${name}` });
        }
        return sendJson(res, 404, { status: "error", message: "unexpected request" });
    });
    t.after(() => mock.close());

    const plugin = makePlugin();
    plugin.settings = serverSettings(plugin, { translationServerUrl: mock.url + "/", translationDualConcurrency: 6 });
    const secretNames = [];
    plugin.getSecret = async (name) => { secretNames.push(name); return secretValue; };
    const progressEvents = [];
    const result = await plugin.runPdf2zhServer({
        input: pdfPath,
        mode: "mono",
        pollIntervalMs: 10,
        timeoutMs: 5000,
        onProgress: (event) => progressEvents.push(event)
    });

    assert.deepEqual(secretNames, ["MINIMAX_API_KEY"]);
    assert.equal(result.mode, "mono");
    assert.equal(result.taskId, "TASK-OK");
    assert.equal(result.filename, "paper.no_watermark.zh-CN.mono.pdf");
    assert.equal(Buffer.from(result.bytes).toString("utf8"), "%PDF-1.7 translated mono");
    assert.ok(progressEvents.some((event) => /队列第 1 位/.test(event.message) && event.queuePosition === 1));
    assert.ok(progressEvents.some((event) => event.progress === 42 && event.message === "translate 42/100"));

    const health = requests.find((entry) => entry.url === "/health");
    assert.ok(health);
    const submitted = requests.find((entry) => entry.method === "POST" && entry.url === "/translate");
    assert.ok(submitted);
    assert.equal(submitted.headers["x-pdf2zh-protocol"], "accepted");
    assert.equal(submitted.headers["x-pdf2zh-plugin-version"], "0.6.9");
    assert.equal(submitted.json.fileName, "paper.pdf");
    assert.equal(submitted.json.fileContent, Buffer.from("%PDF-1.7 original sample").toString("base64"));
    assert.equal(submitted.json.engine, "pdf2zh_next");
    assert.equal(submitted.json.service, "minimax");
    assert.equal(submitted.json.targetLang, "zh-CN");
    assert.equal(submitted.json.sourceLang, "en");
    assert.equal(submitted.json.mono, true);
    assert.equal(submitted.json.dual, false);
    assert.equal(submitted.json.noDual, true);
    assert.equal(submitted.json.noMono, false);
    assert.equal(submitted.json.noWatermark, true);
    assert.equal(submitted.json.asyncJob, true);
    assert.equal(submitted.json.qps, 6);
    assert.equal(submitted.json.poolSize, 0);
    assert.equal(submitted.json.llm_api.apiType, "openai-compatible");
    assert.equal(submitted.json.llm_api.configMode, "replace");
    assert.equal(submitted.json.llm_api.apiUrl, "https://api.minimax.cn/v1");
    assert.equal(submitted.json.llm_api.model, "DeepSeek-Flash");
    assert.equal(submitted.json.llm_api.apiKey, secretValue);
    assert.equal("openai_compatible_reasoning_effort" in submitted.json.llm_api.extraData, false);
    assert.equal("openai_compatible_send_reasoning_effort" in submitted.json.llm_api.extraData, false);
    assert.equal("temperature" in submitted.json.llm_api.extraData, false);
    assert.equal("openai_compatible_reasoning_effort" in submitted.json.llm_api, false);
    assert.equal(submitted.json.llm_api.extraData.openai_compatible_send_temperature, false);
    assert.equal(submitted.json.llm_api.extraData.openai_compatible_timeout, "300");

    const download = requests.find((entry) => entry.url.startsWith("/translatedFile/"));
    assert.equal(download.url, "/translatedFile/paper.no_watermark.zh-CN.mono.pdf");

    let savedSettings = null;
    plugin.saveData = async (name, value) => { if (name === "settings.json") savedSettings = value; };
    plugin.settingsDraft = { ...plugin.settings, translationBackend: "server", translationServerSecretName: "MINIMAX_API_KEY" };
    await plugin.saveSettingsDraft();
    assert.equal(savedSettings.translationBackend, "server");
    assert.equal(savedSettings.translationServerSecretName, "MINIMAX_API_KEY");
    assert.equal(JSON.stringify(savedSettings).includes(secretValue), false);
});

test("runPdf2zhServer only sends reasoning_effort when the optional setting is filled", async (t) => {
    const pdfPath = makeTempPdf(t);
    let submittedBody = null;
    const mock = await startMockServer(({ req, res, json }) => {
        if (req.method === "GET" && req.url === "/health") return sendJson(res, 200, { status: "ok", engines: ["pdf2zh_next"], version: "4.3.5" });
        if (req.method === "POST" && req.url === "/translate") {
            submittedBody = json;
            return sendJson(res, 200, { status: "accepted", taskId: "TASK-EFFORT" });
        }
        if (req.method === "GET" && req.url === "/api/tasks") {
            return sendJson(res, 200, {
                status: "ok",
                tasks: [{ taskId: "TASK-EFFORT", status: "完成", progress: 100, active: false, finished: true, message: "成功生成 1 个文件", fileList: ["paper.no_watermark.zh-CN.mono.pdf"] }]
            });
        }
        if (req.method === "GET" && req.url.startsWith("/translatedFile/")) {
            res.writeHead(200, { "content-type": "application/pdf" });
            res.end(Buffer.from("%PDF-1.7 translated mono"));
            return;
        }
        return sendJson(res, 404, { status: "error" });
    });
    t.after(() => mock.close());

    const plugin = makePlugin();
    plugin.settings = serverSettings(plugin, {
        translationServerUrl: mock.url,
        translationServerReasoningEffort: "  HIGH "
    });
    plugin.getSecret = async () => "test-key";
    await plugin.runPdf2zhServer({ input: pdfPath, mode: "mono", pollIntervalMs: 10, timeoutMs: 5000 });
    assert.ok(submittedBody);
    assert.equal(submittedBody.llm_api.model, "DeepSeek-Flash");
    assert.equal(submittedBody.llm_api.extraData.openai_compatible_reasoning_effort, "high");
    assert.equal(submittedBody.llm_api.extraData.openai_compatible_send_reasoning_effort, true);
    assert.equal(submittedBody.llm_api.extraData.openai_compatible_send_temperature, false);
    assert.equal("temperature" in submittedBody.llm_api.extraData, false);

    const defaultExtra = plugin.pdf2zhServerExtraData("");
    assert.equal("openai_compatible_reasoning_effort" in defaultExtra, false);
    assert.equal("openai_compatible_send_reasoning_effort" in defaultExtra, false);
    const noneExtra = plugin.pdf2zhServerExtraData("none");
    assert.equal(noneExtra.openai_compatible_reasoning_effort, "none");
    assert.equal(noneExtra.openai_compatible_send_reasoning_effort, true);
});

test("pickPdf2zhServerFile chooses mono and dual outputs from the server file list", () => {
    const plugin = makePlugin();
    assert.equal(plugin.pickPdf2zhServerFile(["paper.no_watermark.zh-CN.mono.pdf", "paper.zh-CN.LR_dual.pdf"], "mono"), "paper.no_watermark.zh-CN.mono.pdf");
    assert.equal(plugin.pickPdf2zhServerFile(["paper.no_watermark.zh-CN.mono.pdf", "paper.zh-CN.LR_dual.pdf"], "dual"), "paper.zh-CN.LR_dual.pdf");
    assert.equal(plugin.pickPdf2zhServerFile(["paper.zh-CN.TB_dual.pdf"], "dual"), "paper.zh-CN.TB_dual.pdf");
    assert.equal(plugin.pickPdf2zhServerFile([{ name: "C:\\out\\x.zh-CN.mono.pdf" }], "mono"), "x.zh-CN.mono.pdf");
    assert.equal(plugin.pickPdf2zhServerFile([], "mono"), "");
});

test("runPdf2zhServer cancels the server task when the abort signal fires", async (t) => {
    const pdfPath = makeTempPdf(t);
    let cancelCount = 0;
    let cancelBody = null;
    const mock = await startMockServer(({ req, res, json }) => {
        if (req.url === "/health") return sendJson(res, 200, { status: "ok", engines: ["pdf2zh_next"] });
        if (req.url === "/translate") return sendJson(res, 200, { status: "accepted", taskId: "TASK-CANCEL" });
        if (req.url === "/api/tasks") {
            return sendJson(res, 200, { status: "ok", tasks: [{ taskId: "TASK-CANCEL", status: "running", progress: 10, active: true, finished: false, message: "translate 10/100" }] });
        }
        if (req.url === "/api/task/cancel") {
            cancelCount++;
            cancelBody = json;
            return sendJson(res, 200, { status: "success", message: "已取消" });
        }
        return sendJson(res, 404, { status: "error" });
    });
    t.after(() => mock.close());

    const plugin = makePlugin();
    plugin.settings = serverSettings(plugin, { translationServerUrl: mock.url });
    plugin.getSecret = async () => "test-key";
    const controller = new AbortController();
    let aborted = false;
    await assert.rejects(plugin.runPdf2zhServer({
        input: pdfPath,
        mode: "mono",
        pollIntervalMs: 20,
        timeoutMs: 5000,
        signal: controller.signal,
        onProgress: (event) => {
            if (!aborted && /translate 10\/100/.test(event.message || "")) {
                aborted = true;
                controller.abort();
            }
        }
    }), (error) => {
        assert.equal(error.name, "AbortError");
        return true;
    });
    assert.equal(aborted, true);
    assert.equal(cancelCount, 1);
    assert.deepEqual(cancelBody, { taskId: "TASK-CANCEL" });
});

test("runPdf2zhServer stops polling at the timeout and cancels the server task", async (t) => {
    const pdfPath = makeTempPdf(t);
    let cancelCount = 0;
    const mock = await startMockServer(({ req, res }) => {
        if (req.url === "/health") return sendJson(res, 200, { status: "ok", engines: ["pdf2zh_next"] });
        if (req.url === "/translate") return sendJson(res, 200, { status: "accepted", taskId: "TASK-SLOW" });
        if (req.url === "/api/tasks") return sendJson(res, 200, { status: "ok", tasks: [{ taskId: "TASK-SLOW", status: "running", progress: 0, active: true, finished: false, message: "translate 0/100" }] });
        if (req.url === "/api/task/cancel") { cancelCount++; return sendJson(res, 200, { status: "success" }); }
        return sendJson(res, 404, { status: "error" });
    });
    t.after(() => mock.close());

    const plugin = makePlugin();
    plugin.settings = serverSettings(plugin, { translationServerUrl: mock.url });
    plugin.getSecret = async () => "test-key";
    await assert.rejects(plugin.runPdf2zhServer({ input: pdfPath, mode: "mono", pollIntervalMs: 10, timeoutMs: 30 }), (error) => {
        assert.equal(error.code, "ETIMEDOUT");
        assert.match(error.message, /超时/);
        return true;
    });
    assert.equal(cancelCount, 1);
});

test("runPdf2zhServer maps server error codes to readable Chinese failures without leaking the key", async (t) => {
    const pdfPath = makeTempPdf(t);
    const secretValue = "DO-NOT-LEAK-THIS-KEY";
    const cases = [
        ["API_AUTH_FAILED", "模型服务商拒绝了 API 认证。", /认证失败/],
        ["API_CONFIG_MISSING", "当前所选翻译服务缺少必填配置（如 API Key 或本地服务地址）。", /缺少必填配置/]
    ];
    for (const [errorCode, message, expected] of cases) {
        const mock = await startMockServer(({ req, res }) => {
            if (req.url === "/health") return sendJson(res, 200, { status: "ok", engines: ["pdf2zh_next"] });
            if (req.url === "/translate") return sendJson(res, 200, { status: "accepted", taskId: "TASK-FAIL" });
            if (req.url === "/api/tasks") {
                return sendJson(res, 200, {
                    status: "ok",
                    tasks: [{
                        taskId: "TASK-FAIL",
                        status: "失败",
                        progress: 0,
                        active: false,
                        finished: true,
                        message,
                        error: message,
                        result: { status: "error", errorCode, message, userMessage: message }
                    }]
                });
            }
            return sendJson(res, 404, { status: "error" });
        });
        try {
            const plugin = makePlugin();
            plugin.settings = serverSettings(plugin, { translationServerUrl: mock.url });
            plugin.getSecret = async () => secretValue;
            await assert.rejects(plugin.runPdf2zhServer({ input: pdfPath, mode: "mono", pollIntervalMs: 10, timeoutMs: 2000 }), (error) => {
                assert.match(error.message, expected);
                assert.equal(error.message.includes(secretValue), false);
                return true;
            });
        } finally {
            await mock.close();
        }
    }
});

test("runPdf2zhServer explains missing secrets and unsupported engines", async (t) => {
    const pdfPath = makeTempPdf(t);
    const plugin = makePlugin();
    plugin.settings = serverSettings(plugin);
    plugin.getSecret = async (name) => {
        assert.equal(name, "MINIMAX_API_KEY");
        return "";
    };
    await assert.rejects(plugin.runPdf2zhServer({ input: pdfPath, mode: "mono" }), (error) => {
        assert.match(error.message, /找不到密钥「MINIMAX_API_KEY」/);
        assert.match(error.message, /密钥和变量/);
        return true;
    });

    const unnamed = makePlugin();
    unnamed.settings = serverSettings(unnamed, { translationServerSecretName: "" });
    await assert.rejects(unnamed.runPdf2zhServer({ input: pdfPath, mode: "mono" }), /未配置翻译服务密钥名称/);

    const mock = await startMockServer(({ req, res }) => {
        if (req.url === "/health") return sendJson(res, 200, { status: "ok", engines: ["pdf2zh_next"] });
        return sendJson(res, 404, { status: "error" });
    });
    t.after(() => mock.close());
    const unsupported = makePlugin();
    unsupported.settings = serverSettings(unsupported, { translationServerUrl: mock.url, translationServerEngine: "wenyi" });
    unsupported.getSecret = async () => "test-key";
    await assert.rejects(unsupported.runPdf2zhServer({ input: pdfPath, mode: "mono" }), /不支持引擎「wenyi」/);
});

test("translationAttachment sends server-produced bytes into the existing upload flow", async () => {
    const plugin = makePlugin();
    plugin.settings = serverSettings(plugin, { translationServerUrl: "http://127.0.0.1:8890" });
    let cliCalled = false;
    plugin.runPdf2zh = async () => { cliCalled = true; throw new Error("CLI must not run for the server backend"); };
    const serverCalls = [];
    const producedBytes = new Uint8Array([37, 80, 68, 70, 45]);
    plugin.runPdf2zhServer = async (options) => {
        serverCalls.push(options);
        return { bytes: producedBytes, filename: "paper.zh-CN.no_watermark.mono.pdf", mode: "mono" };
    };
    const calls = [];
    plugin.zoteroRequest = async (requestPath, options = {}) => {
        calls.push({ path: requestPath, options });
        if ((options.method || "GET") === "POST") return { data: { successful: { "0": { key: "NEWATTACH", version: 3 } } } };
        return { data: "file:///C:/Paper%20Life/input%20file.pdf" };
    };
    plugin.withWriteKey = async (operation) => operation("key");
    let uploaded = null;
    plugin.uploadZoteroFile = async (key, bytes, filename, options) => {
        uploaded = { key, bytes, filename, signal: options?.signal };
        return { key, exists: false };
    };
    plugin.recordActivity = async () => {};
    const controller = new AbortController();
    const onProgress = () => {};
    const item = { key: "PAPER001", attachments: [{ key: "PDF1", data: { contentType: "application/pdf" } }] };
    await plugin.translationAttachment(item, "mono", { signal: controller.signal, onProgress });

    assert.equal(cliCalled, false);
    assert.equal(serverCalls.length, 1);
    assert.equal(serverCalls[0].input, "C:/Paper Life/input file.pdf");
    assert.equal(serverCalls[0].mode, "mono");
    assert.equal(serverCalls[0].signal, controller.signal);
    assert.equal(serverCalls[0].onProgress, onProgress);
    assert.equal(uploaded.key, "NEWATTACH");
    assert.equal(uploaded.filename, "paper.zh-CN.no_watermark.mono.pdf");
    assert.deepEqual(Array.from(uploaded.bytes), Array.from(producedBytes));
    assert.equal(uploaded.signal, controller.signal);
    const createCall = calls.find((call) => call.options.method === "POST");
    assert.equal(createCall.options.body[0].title, "paper.zh-CN.no_watermark.mono.pdf");
});

test("runTranslationJob forwards server progress and queue hints to the status display", async () => {
    const plugin = makePlugin();
    plugin.settings.translationConcurrency = 1;
    plugin.library.items = [remoteItem("PAPER001")];
    const rendered = [];
    plugin.renderStatus = (text) => rendered.push(text);
    plugin.translationAttachment = async (item, mode, options) => {
        assert.equal(item.key, "PAPER001");
        assert.equal(mode, "mono");
        options.onProgress({ progress: 0, message: "排队等待中（队列第 1 位）...", queuePosition: 1 });
        options.onProgress({ progress: 50, message: "translate 50/100" });
        return { key: "NEWATTACH" };
    };
    await plugin.queueTranslations(["PAPER001"], "mono");
    await plugin.waitForTranslationIdle();
    assert.ok(rendered.some((text) => /队列第 1 位/.test(text)), rendered.join("\n"));
    assert.ok(rendered.some((text) => /translate 50\/100/.test(text)), rendered.join("\n"));
    assert.equal(plugin.translationJobs.get("PAPER001").status, "completed");
});
