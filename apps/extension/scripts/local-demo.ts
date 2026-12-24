import { createServer } from "node:http";

// A loopback-only fixture for exercising the real extension without a model or account.
const host = "127.0.0.1";
const port = 38431;
createServer((request, response) => {
    if (request.method === "GET" && request.url === "/") {
        response.setHeader("Content-Type", "text/html; charset=utf-8");
        response.end(`<!doctype html><title>SAPO local test</title>
            <h1>SAPO local test</h1>
            <p>Highlight this sentence.</p>
            <p>Translate this sentence.</p>
            <p>Respell this sentence.</p>
            <small>This server returns a fixed reply for both operations.</small>`);
        return;
    }
    if (request.method === "GET" && request.url === "/v1/models") {
        response.setHeader("Content-Type", "application/json");
        response.end(JSON.stringify({ data: [{ id: "sapo-demo" }] }));
        return;
    }
    if (request.method === "POST" && request.url === "/v1/responses") {
        request.resume();
        response.setHeader("Content-Type", "text/event-stream");
        for (const delta of ["Local test ", "passed."]) {
            response.write(
                `data: ${JSON.stringify({ type: "response.output_text.delta", delta })}\n\n`,
            );
        }
        response.end('data: {"type":"response.completed","response":{"status":"completed"}}\n\n');
        return;
    }
    response.writeHead(404).end();
}).listen(port, host, () => {
    console.log(
        `Open http://${host}:${port}/ and set the custom server to http://${host}:${port}/v1`,
    );
});
