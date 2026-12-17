// selftest: the transport module end to end — connect, subscribe, wake on a Send.
// Self-contained: a second connection ("Waker") sends to the first ("Self Test One").
import { InkfinityTransport } from "./transport.mjs";
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

const listener = new InkfinityTransport({ agent: "selftest", name: "Self Test One", log });
const caps = await listener.connect();
log("capabilities:", JSON.stringify(caps));
log("subscribed:", JSON.stringify(await listener.subscribeInbox()));
listener.on("notifications/resources/updated", (p) => log("resources/updated:", JSON.stringify(p)));
listener.listen().catch((e) => log("listen ended:", e?.message));

const waker = new InkfinityTransport({ agent: "waker", name: "Waker", log });
await waker.connect();
await new Promise((r) => setTimeout(r, 500));
log("waker sends ...");
log("send ->", (await waker.call("send", { to: "Self Test One", note: "module selftest: wake over the board" })).text.slice(0, 120));

log("waiting for the wake ...");
const send = await listener.nextSend(20000);
log(send ? "WOKE ON SEND: " + JSON.stringify(send).slice(0, 200) : "no Send arrived");
log("inbox after read:", (await listener.readResource(listener.inbox)).slice(0, 200));
listener.close();
process.exit(0);
